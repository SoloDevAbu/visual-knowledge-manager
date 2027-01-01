fn main() {
    // Pack the large ELF relative relocation table on the Linux smoke host.
    // GLIBC_ABI_DT_RELR requires glibc 2.36. Keep older and cross builds portable.
    let target = std::env::var("TARGET").unwrap_or_default();
    if target == "x86_64-unknown-linux-gnu"
        && std::env::var("HOST").as_deref() == Ok(target.as_str())
        && std::env::var("PROFILE").as_deref() == Ok("release")
        && std::process::Command::new("getconf")
            .arg("GNU_LIBC_VERSION")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .and_then(|version| version.trim().strip_prefix("glibc 2.")?.parse::<u32>().ok())
            .is_some_and(|minor| minor >= 36)
    {
        println!("cargo:rustc-link-arg-bin=visual-knowledge-manager=-Wl,-z,pack-relative-relocs");
    }
    tauri_build::build()
}
