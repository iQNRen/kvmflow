fn configure_windows_test_manifest() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        // `muda` uses `TaskDialogIndirect`, which requires ComCtl32 v6.
        // `tauri_build` embeds that manifest only for bin targets, not `--tests`.
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
}

fn main() {
    configure_windows_test_manifest();
    ensure_windows_input_helper_sidecar_placeholder();
    compile_macos_virtual_display();
    tauri_build::build()
}

fn compile_macos_virtual_display() {
    let Ok(target_os) = std::env::var("CARGO_CFG_TARGET_OS") else {
        return;
    };
    if target_os != "macos" {
        return;
    }
    println!("cargo:rerun-if-changed=macos/virtual_display.m");

    let out_dir = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let obj_path = out_dir.join("virtual_display.o");
    let lib_path = out_dir.join("libkvmflow_virtual_display.a");

    let status = std::process::Command::new("clang")
        .args([
            "-c",
            "-O2",
            "-fobjc-arc",
            "-Wall",
            "-Wextra",
            "-o",
            obj_path.to_str().expect("utf8 path"),
            "macos/virtual_display.m",
        ])
        .status()
        .expect("invoke clang for virtual_display.m");
    assert!(status.success(), "clang failed compiling virtual_display.m");

    let ar_status = std::process::Command::new("ar")
        .args([
            "rcs",
            lib_path.to_str().expect("utf8 path"),
            obj_path.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("invoke ar for virtual_display.o");
    assert!(ar_status.success(), "ar failed archiving libkvmflow_virtual_display.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=kvmflow_virtual_display");
    for framework in [
        "Cocoa",
        "CoreGraphics",
        "CoreImage",
        "CoreMedia",
        "CoreVideo",
        "ImageIO",
        "ScreenCaptureKit",
        "VideoToolbox",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}

fn ensure_windows_input_helper_sidecar_placeholder() {
    let Ok(target) = std::env::var("TARGET") else {
        return;
    };
    if !target.contains("windows") {
        return;
    }

    let Ok(manifest_dir) = std::env::var("CARGO_MANIFEST_DIR") else {
        return;
    };
    let sidecar = std::path::PathBuf::from(manifest_dir)
        .join("binaries")
        .join(format!("kvmflow-input-helper-{target}.exe"));
    if sidecar.exists() {
        return;
    }

    if let Some(parent) = sidecar.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(sidecar, []);
}
