//! Image Studio: batch compress / convert / resize (metadata stripped) + native Windows OCR.

use super::{Progress, file_size, output_path, require_absolute};
use crate::models::{
    AppError, AppResult, BatchSummary, FileOutcome, ImageFormatOpt, ImageOptions, ProgressPayload,
    ResizeMode, blocking,
};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::{
    DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, RgbImage,
    metadata::Orientation,
};
use rayon::prelude::*;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::ipc::Channel;

#[tauri::command]
pub async fn process_images(
    inputs: Vec<PathBuf>,
    output_dir: Option<PathBuf>,
    options: ImageOptions,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<BatchSummary> {
    require_absolute(&inputs)?;
    validate(&options)?;
    blocking(move || {
        let started = Instant::now();
        if let Some(dir) = &output_dir {
            std::fs::create_dir_all(dir)?;
        }
        let progress = Progress::new(on_progress, inputs.len());
        let outcomes = inputs
            .par_iter()
            .map(|input| {
                let outcome = process_one(input, output_dir.as_deref(), &options)
                    .unwrap_or_else(|e| FileOutcome::failed(input, e));
                progress.tick(input);
                outcome
            })
            .collect();
        Ok(BatchSummary::from_outcomes(outcomes, started))
    })
    .await
}

pub fn validate(o: &ImageOptions) -> AppResult<()> {
    if !(1..=100).contains(&o.quality) {
        return Err(AppError::invalid("Quality must be between 1 and 100"));
    }
    if let ResizeMode::Percent { percent } = o.resize
        && !(1.0..=1000.0).contains(&percent)
    {
        return Err(AppError::invalid(
            "Resize percent must be between 1 and 1000",
        ));
    }
    Ok(())
}

fn process_one(
    input: &Path,
    output_dir: Option<&Path>,
    o: &ImageOptions,
) -> AppResult<FileOutcome> {
    let bytes_in = file_size(input);
    let (img, source_format) = load_oriented(input)?;
    let target = match o.format {
        ImageFormatOpt::Keep => match source_format {
            Some(ImageFormat::Jpeg) => ImageFormatOpt::Jpeg,
            Some(ImageFormat::WebP) => ImageFormatOpt::Webp,
            _ => ImageFormatOpt::Png,
        },
        f => f,
    };
    let resized = resize(img, &o.resize);
    let mut bytes = encode(&resized, target, o)?;

    let same_format = matches!(
        (target, source_format),
        (ImageFormatOpt::Png, Some(ImageFormat::Png))
            | (ImageFormatOpt::Jpeg, Some(ImageFormat::Jpeg))
            | (ImageFormatOpt::Webp, Some(ImageFormat::WebP))
    );
    // Re-encoding an already-optimal file can grow it; never hand back a bigger copy of the same image.
    // Metadata is kept in that case, which is the price of not inflating the file.
    if same_format && o.resize == ResizeMode::None && bytes.len() as u64 >= bytes_in {
        bytes = std::fs::read(input)?;
    }

    let ext = match target {
        ImageFormatOpt::Jpeg => "jpg",
        ImageFormatOpt::Webp => "webp",
        _ => "png",
    };
    let suffix = if output_dir.is_some() { "" } else { "-fluxkit" };
    let out = output_path(input, output_dir, suffix, ext);
    std::fs::write(&out, &bytes)?;
    Ok(FileOutcome::ok(input, out, bytes_in, bytes.len() as u64))
}

/// Decodes and applies the EXIF orientation so pixels stay upright once metadata is stripped.
pub fn load_oriented(path: &Path) -> AppResult<(DynamicImage, Option<ImageFormat>)> {
    let reader = ImageReader::open(path)?.with_guessed_format()?;
    let format = reader.format();
    let mut decoder = reader.into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok((img, format))
}

fn resize(img: DynamicImage, mode: &ResizeMode) -> DynamicImage {
    let (w, h) = (img.width(), img.height());
    match *mode {
        ResizeMode::None => img,
        ResizeMode::Percent { percent } => {
            let scale = percent / 100.0;
            let nw = ((w as f32 * scale).round() as u32).max(1);
            let nh = ((h as f32 * scale).round() as u32).max(1);
            img.resize_exact(nw, nh, FilterType::Lanczos3)
        }
        ResizeMode::Fit {
            max_width,
            max_height,
        } => {
            let bw = if max_width == 0 { w } else { max_width.min(w) };
            let bh = if max_height == 0 {
                h
            } else {
                max_height.min(h)
            };
            if bw >= w && bh >= h {
                img
            } else {
                img.resize(bw, bh, FilterType::Lanczos3)
            }
        }
    }
}

fn encode(img: &DynamicImage, target: ImageFormatOpt, o: &ImageOptions) -> AppResult<Vec<u8>> {
    let mut buf = Vec::new();
    match target {
        ImageFormatOpt::Jpeg => {
            let rgb = flatten_on_white(img);
            JpegEncoder::new_with_quality(&mut buf, o.quality).write_image(
                rgb.as_raw(),
                rgb.width(),
                rgb.height(),
                image::ExtendedColorType::Rgb8,
            )?;
        }
        ImageFormatOpt::Webp => {
            let rgba = img.to_rgba8();
            let enc = webp::Encoder::from_rgba(rgba.as_raw(), rgba.width(), rgba.height());
            let mem = if o.lossless {
                enc.encode_lossless()
            } else {
                enc.encode(o.quality as f32)
            };
            buf.extend_from_slice(&mem);
        }
        ImageFormatOpt::Png | ImageFormatOpt::Keep => {
            let img = normalize_for_png(img);
            PngEncoder::new(&mut buf).write_image(
                img.as_bytes(),
                img.width(),
                img.height(),
                img.color().into(),
            )?;
            // Level 2 is oxipng's own default: big wins, still fast on batches.
            buf = oxipng::optimize_from_memory(&buf, &oxipng::Options::from_preset(2))
                .map_err(|e| AppError::invalid(format!("PNG optimization failed: {e}")))?;
        }
    }
    Ok(buf)
}

/// PNG supports 8/16-bit gray/RGB(A); float images (e.g. from TIFF) are converted.
fn normalize_for_png(img: &DynamicImage) -> std::borrow::Cow<'_, DynamicImage> {
    match img {
        DynamicImage::ImageRgb32F(_) => {
            std::borrow::Cow::Owned(DynamicImage::ImageRgb16(img.to_rgb16()))
        }
        DynamicImage::ImageRgba32F(_) => {
            std::borrow::Cow::Owned(DynamicImage::ImageRgba16(img.to_rgba16()))
        }
        _ => std::borrow::Cow::Borrowed(img),
    }
}

/// Composites transparency onto white (JPEG and PDF have no alpha; dropping it turns it black).
pub fn flatten_on_white(img: &DynamicImage) -> RgbImage {
    if !img.color().has_alpha() {
        return img.to_rgb8();
    }
    let rgba = img.to_rgba8();
    RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let a = a as u16;
        let blend = |c: u8| ((c as u16 * a + 255 * (255 - a)) / 255) as u8;
        image::Rgb([blend(r), blend(g), blend(b)])
    })
}

// ---------- OCR ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrOutcome {
    pub path: PathBuf,
    pub text: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLanguage {
    pub tag: String,
    pub name: String,
}

/// `language`: BCP-47 tag from `ocr_languages`; None = the user's Windows profile languages.
#[tauri::command]
pub async fn ocr_images(
    paths: Vec<PathBuf>,
    language: Option<String>,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<Vec<OcrOutcome>> {
    require_absolute(&paths)?;
    blocking(move || {
        let engine = ocr::engine(language.as_deref())?;
        let progress = Progress::new(on_progress, paths.len());
        // One engine, sequential: OCR is fast and the engine is not shared across threads.
        let out = paths
            .iter()
            .map(|path| {
                let result = load_oriented(path).and_then(|(img, _)| ocr::recognize(&engine, img));
                progress.tick(path);
                match result {
                    Ok(text) => OcrOutcome {
                        path: path.clone(),
                        text,
                        error: None,
                    },
                    Err(e) => OcrOutcome {
                        path: path.clone(),
                        text: String::new(),
                        error: Some(e.to_string()),
                    },
                }
            })
            .collect();
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn ocr_languages() -> AppResult<Vec<OcrLanguage>> {
    blocking(ocr::languages).await
}

#[cfg(windows)]
mod ocr {
    use super::{AppError, AppResult, OcrLanguage};
    use image::DynamicImage;
    use image::imageops::FilterType;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::core::HSTRING;

    pub fn engine(language: Option<&str>) -> AppResult<OcrEngine> {
        let created = match language {
            Some(tag) => {
                OcrEngine::TryCreateFromLanguage(&Language::CreateLanguage(&HSTRING::from(tag))?)
            }
            None => OcrEngine::TryCreateFromUserProfileLanguages(),
        };
        // Both return null (surfaced as Err) when no matching OCR language pack is installed.
        created.map_err(|_| {
            AppError::Unsupported(
                "No Windows OCR language is available. Install one in Settings > Time & language > \
                 Language & region > (language) > Language options > Optical character recognition."
                    .into(),
            )
        })
    }

    pub fn recognize(engine: &OcrEngine, img: DynamicImage) -> AppResult<String> {
        let max = OcrEngine::MaxImageDimension()?;
        let img = if img.width() > max || img.height() > max {
            img.resize(max, max, FilterType::Triangle)
        } else {
            img
        };
        let (w, h) = (img.width(), img.height());
        let mut bgra = img.into_rgba8().into_raw();
        bgra.chunks_exact_mut(4).for_each(|px| px.swap(0, 2));

        let writer = DataWriter::new()?;
        writer.WriteBytes(&bgra)?;
        let buffer = writer.DetachBuffer()?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &buffer,
            BitmapPixelFormat::Bgra8,
            w as i32,
            h as i32,
        )?;
        let result = engine.RecognizeAsync(&bitmap)?.join()?;

        // OcrResult::Text() joins lines with spaces; keep real line breaks for .txt/.md export.
        let mut text = String::new();
        for line in result.Lines()? {
            text.push_str(&line.Text()?.to_string_lossy());
            text.push('\n');
        }
        Ok(text)
    }

    pub fn languages() -> AppResult<Vec<OcrLanguage>> {
        let mut out = Vec::new();
        for lang in OcrEngine::AvailableRecognizerLanguages()? {
            out.push(OcrLanguage {
                tag: lang.LanguageTag()?.to_string_lossy(),
                name: lang.DisplayName()?.to_string_lossy(),
            });
        }
        Ok(out)
    }
}

#[cfg(not(windows))]
mod ocr {
    use super::{AppError, AppResult, OcrLanguage};
    use image::DynamicImage;

    pub struct Unavailable;

    fn unsupported() -> AppError {
        AppError::Unsupported(
            "Native OCR uses Windows.Media.Ocr and is only available on Windows.".into(),
        )
    }
    pub fn engine(_language: Option<&str>) -> AppResult<Unavailable> {
        Err(unsupported())
    }
    pub fn recognize(_engine: &Unavailable, _img: DynamicImage) -> AppResult<String> {
        Err(unsupported())
    }
    pub fn languages() -> AppResult<Vec<OcrLanguage>> {
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};

    fn opts(format: ImageFormatOpt, resize: ResizeMode) -> ImageOptions {
        ImageOptions {
            format,
            quality: 80,
            lossless: false,
            resize,
        }
    }

    #[test]
    fn fit_never_upscales_and_keeps_aspect() {
        let img = DynamicImage::new_rgb8(4000, 2000);
        let r = resize(
            img.clone(),
            &ResizeMode::Fit {
                max_width: 1920,
                max_height: 0,
            },
        );
        assert_eq!((r.width(), r.height()), (1920, 960));
        let r = resize(
            img,
            &ResizeMode::Fit {
                max_width: 8000,
                max_height: 8000,
            },
        );
        assert_eq!((r.width(), r.height()), (4000, 2000));
    }

    #[test]
    fn transparent_pixels_flatten_to_white() {
        let mut img = RgbaImage::new(1, 1);
        img.put_pixel(0, 0, Rgba([0, 0, 0, 0]));
        assert_eq!(
            flatten_on_white(&DynamicImage::ImageRgba8(img))
                .get_pixel(0, 0)
                .0,
            [255, 255, 255]
        );
    }

    #[test]
    fn converts_png_to_webp_and_jpeg_on_disk() {
        let dir = std::env::temp_dir().join(format!("fluxkit-img-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("pic.png");
        let img = RgbaImage::from_fn(64, 32, |x, y| Rgba([x as u8 * 4, y as u8 * 8, 128, 200]));
        img.save(&src).unwrap();

        for (fmt, ext) in [
            (ImageFormatOpt::Webp, "webp"),
            (ImageFormatOpt::Jpeg, "jpg"),
            (ImageFormatOpt::Png, "png"),
        ] {
            let o = process_one(
                &src,
                None,
                &opts(fmt, ResizeMode::Percent { percent: 50.0 }),
            )
            .unwrap();
            let out = o.output.unwrap();
            assert_eq!(out.extension().unwrap(), ext);
            let back = image::open(&out).unwrap();
            assert_eq!((back.width(), back.height()), (32, 16));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
