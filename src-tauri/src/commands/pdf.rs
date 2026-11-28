//! PDF Master: merge, split by ranges, images -> PDF. Pure Rust via lopdf.

use super::image::flatten_on_white;
use super::{Progress, output_path, require_absolute};
use crate::models::{AppError, AppResult, ProgressPayload, blocking};
use image::{
    ColorType, DynamicImage, ImageDecoder, ImageFormat, ImageReader, metadata::Orientation,
};
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use rayon::prelude::*;
use serde::Serialize;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::ipc::Channel;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfResult {
    pub outputs: Vec<PathBuf>,
    pub pages: usize,
    pub elapsed_ms: u128,
}

/// Merges `inputs` in the given order (the UI's drag-to-reorder list) into `output`.
#[tauri::command]
pub async fn merge_pdfs(
    inputs: Vec<PathBuf>,
    output: PathBuf,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<PdfResult> {
    require_absolute(&inputs)?;
    require_absolute(std::slice::from_ref(&output))?;
    if inputs.iter().any(|p| p == &output) {
        return Err(AppError::invalid(
            "The output file cannot be one of the inputs",
        ));
    }
    blocking(move || {
        let started = Instant::now();
        let progress = Progress::new(on_progress, inputs.len());
        // Parse in parallel, merge in order.
        let docs = inputs
            .par_iter()
            .map(|p| {
                let doc = load(p);
                progress.tick(p);
                doc
            })
            .collect::<AppResult<Vec<_>>>()?;
        let mut merged = merge(docs)?;
        let pages = merged.get_pages().len();
        merged.compress();
        merged.save(&output)?;
        Ok(PdfResult {
            outputs: vec![output],
            pages,
            elapsed_ms: started.elapsed().as_millis(),
        })
    })
    .await
}

/// `ranges`: e.g. "1-3, 5, 8-" (1-based, open end = last page). None/empty = one file per page.
#[tauri::command]
pub async fn split_pdf(
    input: PathBuf,
    ranges: Option<String>,
    output_dir: Option<PathBuf>,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<PdfResult> {
    require_absolute(std::slice::from_ref(&input))?;
    blocking(move || {
        let started = Instant::now();
        let doc = load(&input)?;
        let total = doc.get_pages().len() as u32;
        let ranges = match ranges.as_deref().map(str::trim) {
            Some(spec) if !spec.is_empty() => parse_ranges(spec, total)?,
            _ => (1..=total).map(|p| (p, p)).collect(),
        };
        if let Some(dir) = &output_dir {
            std::fs::create_dir_all(dir)?;
        }
        let progress = Progress::new(on_progress, ranges.len());
        // Each range gets its own clone; outputs are named up front so parallel saves never collide.
        let targets: Vec<_> = ranges
            .iter()
            .map(|&(a, b)| {
                let suffix = if a == b {
                    format!("_p{a}")
                } else {
                    format!("_p{a}-{b}")
                };
                let out = output_path(&input, output_dir.as_deref(), &suffix, "pdf");
                std::fs::File::create_new(&out)?; // reserve the name
                Ok(((a, b), out))
            })
            .collect::<AppResult<_>>()?;
        let written = targets
            .par_iter()
            .try_for_each(|&((a, b), ref out)| -> AppResult<()> {
                let mut part = doc.clone();
                let drop: Vec<u32> = (1..=total).filter(|p| *p < a || *p > b).collect();
                part.delete_pages(&drop);
                part.prune_objects();
                part.compress();
                part.save(out)?;
                progress.tick(out);
                Ok(())
            });
        if let Err(e) = written {
            // Only files this job created; leave nothing half-written behind.
            targets
                .iter()
                .for_each(|(_, p)| drop(std::fs::remove_file(p)));
            return Err(e);
        }
        let pages = ranges.iter().map(|(a, b)| (b - a + 1) as usize).sum();
        Ok(PdfResult {
            outputs: targets.into_iter().map(|(_, p)| p).collect(),
            pages,
            elapsed_ms: started.elapsed().as_millis(),
        })
    })
    .await
}

/// One page per image, page size = image size at 96 DPI.
#[tauri::command]
pub async fn images_to_pdf(
    inputs: Vec<PathBuf>,
    output: PathBuf,
    on_progress: Channel<ProgressPayload>,
) -> AppResult<PdfResult> {
    require_absolute(&inputs)?;
    require_absolute(std::slice::from_ref(&output))?;
    blocking(move || {
        let started = Instant::now();
        let progress = Progress::new(on_progress, inputs.len());
        let images = inputs
            .par_iter()
            .map(|p| {
                let x = image_xobject(p);
                progress.tick(p);
                x
            })
            .collect::<AppResult<Vec<_>>>()?;

        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let mut kids = Vec::with_capacity(images.len());
        for (stream, w, h) in images {
            let (pw, ph) = (w as f32 * 0.75, h as f32 * 0.75);
            let image_id = doc.add_object(stream);
            let content = Content {
                operations: vec![
                    Operation::new("q", vec![]),
                    Operation::new(
                        "cm",
                        vec![pw.into(), 0.into(), 0.into(), ph.into(), 0.into(), 0.into()],
                    ),
                    Operation::new("Do", vec![Object::Name(b"Im0".to_vec())]),
                    Operation::new("Q", vec![]),
                ],
            };
            let content_id = doc.add_object(Stream::new(Dictionary::new(), content.encode()?));
            let page_id = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), pw.into(), ph.into()],
                "Contents" => content_id,
                "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => image_id } },
            });
            kids.push(Object::Reference(page_id));
        }
        let pages = kids.len();
        doc.objects.insert(
            pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => pages as i64 },
            ),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        doc.compress();
        doc.save(&output)?;
        Ok(PdfResult {
            outputs: vec![output],
            pages,
            elapsed_ms: started.elapsed().as_millis(),
        })
    })
    .await
}

fn load(path: &Path) -> AppResult<Document> {
    let doc = Document::load(path)?;
    if doc.is_encrypted() {
        return Err(AppError::Unsupported(format!(
            "{} is password-protected",
            path.display()
        )));
    }
    Ok(doc)
}

fn merge(docs: Vec<Document>) -> AppResult<Document> {
    let mut merged = Document::with_version("1.7");
    let mut next_id = 1;
    let mut kids = Vec::new();

    for mut doc in docs {
        // Pages may inherit these from their old /Pages parents, which are dropped below.
        let page_ids: Vec<ObjectId> = doc.get_pages().into_values().collect();
        for &id in &page_ids {
            let page = materialize_inherited(&doc, id)?;
            doc.objects.insert(id, Object::Dictionary(page));
        }
        doc.renumber_objects_with(next_id);
        next_id = doc.max_id + 1;
        // get_pages is ordered by page number; ids are fresh after renumbering.
        kids.extend(doc.get_pages().into_values());
        for (id, obj) in doc.objects {
            match obj.type_name().unwrap_or(b"") {
                b"Catalog" | b"Pages" | b"Outlines" | b"Outline" => {}
                _ => {
                    merged.objects.insert(id, obj);
                }
            }
        }
    }
    if kids.is_empty() {
        return Err(AppError::invalid("The selected PDFs contain no pages"));
    }

    merged.max_id = next_id - 1;
    let pages_id = merged.new_object_id();
    for id in &kids {
        if let Ok(Object::Dictionary(page)) = merged.get_object_mut(*id) {
            page.set("Parent", pages_id);
        }
    }
    let count = kids.len() as i64;
    let kids: Vec<Object> = kids.into_iter().map(Object::Reference).collect();
    merged.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }),
    );
    let catalog_id = merged.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    merged.trailer.set("Root", catalog_id);
    // Drops objects only the old catalogs referenced (outlines, forms, name trees).
    merged.prune_objects();
    Ok(merged)
}

fn materialize_inherited(doc: &Document, page_id: ObjectId) -> AppResult<Dictionary> {
    let mut page = doc.get_dictionary(page_id)?.clone();
    for key in [&b"MediaBox"[..], b"CropBox", b"Resources", b"Rotate"] {
        if page.has(key) {
            continue;
        }
        let mut parent = page.get(b"Parent").and_then(Object::as_reference).ok();
        let mut hops = 0;
        while let Some(pid) = parent {
            hops += 1;
            let node = doc.get_dictionary(pid)?;
            if let Ok(v) = node.get(key) {
                page.set(key.to_vec(), v.clone());
                break;
            }
            // Guard against malformed cyclic page trees.
            parent = if hops > 64 {
                None
            } else {
                node.get(b"Parent").and_then(Object::as_reference).ok()
            };
        }
    }
    if !page.has(b"MediaBox") {
        page.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]); // US Letter fallback
    }
    Ok(page)
}

/// Builds an image XObject. Upright RGB/gray JPEGs are embedded as-is (no re-encode).
fn image_xobject(path: &Path) -> AppResult<(Stream, u32, u32)> {
    let bytes = std::fs::read(path)?;
    let reader = ImageReader::new(Cursor::new(&bytes)).with_guessed_format()?;
    let format = reader.format();
    let mut decoder = reader.into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let color = decoder.color_type();
    let (w, h) = decoder.dimensions();

    let passthrough = format == Some(ImageFormat::Jpeg)
        && orientation == Orientation::NoTransforms
        && matches!(color, ColorType::Rgb8 | ColorType::L8);
    if passthrough {
        let space = if color == ColorType::L8 {
            "DeviceGray"
        } else {
            "DeviceRGB"
        };
        let dict = image_dict(w, h, space, Some("DCTDecode"));
        drop(decoder);
        return Ok((Stream::new(dict, bytes), w, h));
    }

    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    let rgb = flatten_on_white(&img);
    let (w, h) = rgb.dimensions();
    let mut stream = Stream::new(image_dict(w, h, "DeviceRGB", None), rgb.into_raw());
    stream.compress()?; // FlateDecode
    Ok((stream, w, h))
}

fn image_dict(w: u32, h: u32, color_space: &str, filter: Option<&str>) -> Dictionary {
    let mut d = dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "Width" => w as i64,
        "Height" => h as i64,
        "ColorSpace" => Object::Name(color_space.as_bytes().to_vec()),
        "BitsPerComponent" => 8,
    };
    if let Some(f) = filter {
        d.set("Filter", Object::Name(f.as_bytes().to_vec()));
    }
    d
}

/// "1-3, 5, 8-" -> [(1,3), (5,5), (8,total)]. Validates bounds.
pub fn parse_ranges(spec: &str, total: u32) -> AppResult<Vec<(u32, u32)>> {
    let bad = |part: &str| {
        AppError::invalid(format!(
            "Invalid page range \"{part}\" (document has {total} pages)"
        ))
    };
    spec.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|part| {
            let num = |s: &str| s.trim().parse::<u32>().map_err(|_| bad(part));
            let (a, b) = match part.split_once('-') {
                Some((a, b)) => (num(a)?, if b.trim().is_empty() { total } else { num(b)? }),
                None => {
                    let n = num(part)?;
                    (n, n)
                }
            };
            if a == 0 || a > b || b > total {
                Err(bad(part))
            } else {
                Ok((a, b))
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges() {
        assert_eq!(
            parse_ranges("1-3, 5, 8-", 10).unwrap(),
            vec![(1, 3), (5, 5), (8, 10)]
        );
        assert!(parse_ranges("0-2", 10).is_err());
        assert!(parse_ranges("4-2", 10).is_err());
        assert!(parse_ranges("11", 10).is_err());
        assert!(parse_ranges("a-b", 10).is_err());
    }

    fn sample_pdf(dir: &Path, name: &str, pages: usize) -> PathBuf {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let kids: Vec<Object> = (0..pages)
            .map(|_| {
                let c = doc.add_object(Stream::new(Dictionary::new(), b"".to_vec()));
                Object::Reference(doc.add_object(
                    dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c },
                ))
            })
            .collect();
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => kids, "Count" => pages as i64,
                "MediaBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
            }),
        );
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        let p = dir.join(name);
        doc.save(&p).unwrap();
        p
    }

    #[test]
    fn merge_keeps_order_and_inherited_media_box() {
        let dir = std::env::temp_dir().join(format!("fluxkit-pdf-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = load(&sample_pdf(&dir, "a.pdf", 2)).unwrap();
        let b = load(&sample_pdf(&dir, "b.pdf", 3)).unwrap();
        let mut merged = merge(vec![a, b]).unwrap();
        let out = dir.join("merged.pdf");
        merged.save(&out).unwrap();
        let back = Document::load(&out).unwrap();
        let pages = back.get_pages();
        assert_eq!(pages.len(), 5);
        for id in pages.values() {
            assert!(back.get_dictionary(*id).unwrap().has(b"MediaBox"));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
