//! "Open with FluxKit" for the Windows 11 Explorer context menu.
//!
//! Packaged apps add top-level (non "Show more options") menu entries through an
//! `IExplorerCommand` COM class that the MSIX manifest registers as a surrogate server
//! (see packaging/msix/AppxManifest.xml). Explorer loads this DLL in dllhost.exe; on click
//! it starts FluxKit with the selected paths, and FluxKit's single-instance handler forwards
//! them to an already-running window.
#![cfg(windows)]

use std::ffi::c_void;
use std::path::PathBuf;
use std::process::Command;
use std::ptr::null_mut;

use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_FAIL, E_NOTIMPL, E_POINTER, HMODULE,
    S_FALSE,
};
use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx, IClassFactory, IClassFactory_Impl};
use windows::Win32::System::LibraryLoader::{
    GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
    GetModuleFileNameW, GetModuleHandleExW,
};
use windows::Win32::UI::Shell::{
    ECF_DEFAULT, ECS_ENABLED, IEnumExplorerCommand, IExplorerCommand, IExplorerCommand_Impl,
    IShellItemArray, SHStrDupW, SIGDN_FILESYSPATH,
};
use windows_core::{
    BOOL, GUID, HRESULT, HSTRING, IUnknown, Interface, PCWSTR, PWSTR, Ref, Result, implement,
};

/// Must match `com:Class Id` and `desktop5:Verb Clsid` in AppxManifest.xml.
pub const CLSID_OPEN_WITH_FLUXKIT: GUID = GUID::from_u128(0x6b9f8a06_0bcd_4e69_b95a_35b87e704c3c);

/// Windows' CreateProcess limit is 32,767 chars; above this the list goes through a temp file.
const MAX_INLINE_ARGS: usize = 30_000;

#[implement(IExplorerCommand)]
struct OpenWithFluxKit;

impl IExplorerCommand_Impl for OpenWithFluxKit_Impl {
    fn GetTitle(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        dup("Open with FluxKit")
    }

    fn GetIcon(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        dup(&format!("{},0", module_dir().join("fluxkit.exe").display()))
    }

    fn GetToolTip(&self, _: Ref<IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }

    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(CLSID_OPEN_WITH_FLUXKIT)
    }

    fn GetState(&self, _: Ref<IShellItemArray>, _: BOOL) -> Result<u32> {
        Ok(ECS_ENABLED.0 as u32)
    }

    fn Invoke(&self, items: Ref<IShellItemArray>, _: Ref<IBindCtx>) -> Result<()> {
        let paths = selected_paths(items.ok()?)?;
        if paths.is_empty() {
            return Ok(());
        }
        launch(&paths)
            .map_err(|e| windows_core::Error::new(E_FAIL, format!("Could not start FluxKit: {e}")))
    }

    fn GetFlags(&self) -> Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }

    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        outer: Ref<IUnknown>,
        riid: *const GUID,
        ppv: *mut *mut c_void,
    ) -> Result<()> {
        if ppv.is_null() {
            return Err(E_POINTER.into());
        }
        unsafe { *ppv = null_mut() };
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let command: IExplorerCommand = OpenWithFluxKit.into();
        unsafe { command.query(riid, ppv).ok() }
    }

    fn LockServer(&self, _: BOOL) -> Result<()> {
        Ok(())
    }
}

/// # Safety
/// Called by COM with valid pointers (checked for null anyway).
#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    if ppv.is_null() || rclsid.is_null() || riid.is_null() {
        return E_POINTER;
    }
    unsafe { *ppv = null_mut() };
    if unsafe { *rclsid } != CLSID_OPEN_WITH_FLUXKIT {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = Factory.into();
    unsafe { factory.query(riid, ppv) }
}

/// Runs in a short-lived dllhost surrogate, so staying loaded is harmless and avoids refcount bookkeeping.
#[unsafe(no_mangle)]
pub extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}

fn dup(s: &str) -> Result<PWSTR> {
    unsafe { SHStrDupW(&HSTRING::from(s)) }
}

/// File-system paths of the selection; virtual items (inside zips, Control Panel...) are skipped.
fn selected_paths(items: &IShellItemArray) -> Result<Vec<String>> {
    let count = unsafe { items.GetCount()? };
    Ok((0..count)
        .filter_map(|i| {
            let item = unsafe { items.GetItemAt(i) }.ok()?;
            let raw = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }.ok()?;
            let path = unsafe { raw.to_string() }.ok();
            unsafe { CoTaskMemFree(Some(raw.0 as *const c_void)) };
            path
        })
        .collect())
}

/// Folder this DLL was loaded from, i.e. the package install directory.
fn module_dir() -> PathBuf {
    static ANCHOR: u8 = 0;
    let mut module = HMODULE::default();
    let mut buf = [0u16; 1024];
    let len = unsafe {
        GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            PCWSTR(&ANCHOR as *const u8 as *const u16),
            &mut module,
        )
        .map(|()| GetModuleFileNameW(Some(module), &mut buf))
        .unwrap_or(0)
    };
    PathBuf::from(String::from_utf16_lossy(&buf[..len as usize]))
        .parent()
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// Starts FluxKit through its app execution alias so the new process gets package identity
/// (same virtualized AppData, so presets match). Falls back to the exe beside this DLL.
fn target_exe() -> PathBuf {
    let alias = std::env::var_os("LOCALAPPDATA")
        .map(|d| PathBuf::from(d).join(r"Microsoft\WindowsApps\fluxkit.exe"));
    // The alias is an AppExecLink reparse point: check the link itself, not its target.
    match alias {
        Some(a) if a.symlink_metadata().is_ok() => a,
        _ => module_dir().join("fluxkit.exe"),
    }
}

fn launch(paths: &[String]) -> std::io::Result<()> {
    let mut cmd = Command::new(target_exe());
    let total: usize = paths.iter().map(|p| p.len() + 3).sum();
    if total > MAX_INLINE_ARGS {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let list =
            std::env::temp_dir().join(format!("fluxkit-open-{}-{nanos}.txt", std::process::id()));
        std::fs::write(&list, paths.join("\n"))?;
        cmd.arg("--paths-from").arg(list);
    } else {
        cmd.args(paths);
    }
    cmd.spawn().map(drop)
}
