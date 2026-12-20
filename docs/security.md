# Security and privacy

The production shell uses local bundled assets, CSP limited to self and Tauri IPC, a main-window capability with no plugin grants and disabled file drops. No analytics, account, remote content, general filesystem API or shell access. Development alone allows Vite HMR and injected styles. Never expose the dev server or enable debugging ports in shipped code.

Custom commands need explicit authorization in Rust even with empty plugin permissions. The only command accepts no user paths or SQL, checks the main window, writes only to the application data directory and returns fixed errors. The database is local plaintext under com.solodevabu.visualknowledgemanager in LocalAppData on Windows or Library/Application Support on macOS. Protect access with OS accounts and disk encryption. Do not log user content or commit secrets.

Before adding imports, cap counts, sizes, decompression ratios and decode time. Validate content and extensions, canonicalize paths, reject traversal and symlink escapes, isolate parsers and never execute attachments. Sanitize pasted HTML to a schema. Render untrusted documents without scripts, forms, remote resources or IPC. Require deliberate consent before opening vetted HTTPS links in the system browser.

Make metadata fetching opt-in and isolated from cookies and credentials. Allow only approved protocols, validate resolved IPs at connection and every redirect, reject private, local and metadata destinations, bound responses and strip active content. Keep parser and runtime patches current. Review every permission expansion, maintain license notices, test backup restoration and plan signing and notarization before release.
