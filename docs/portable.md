# VKM portable packages, version 1

A `.vkm` file transfers a snapshot into a **new workspace**. An import never replaces the source or merges into an existing workspace. Packages are unencrypted. SHA-256 detects damage and changes between review and import. It does not authenticate the sender.

## Scope

- Workspace exports include projects, folders, collections and membership, boards and cameras, all items and structured documents, file references, bookmarks and overrides, drawing and container geometry, annotations, relationships and live connectors, tags, fields, smart collections and saved searches.
- A board export includes its folder lineage, collection membership, placed items and their assets, annotations, applicable tags and fields, and edges between included items. Other boards, saved queries and unplaced items stay behind. An internal note mention outside the selection becomes an unavailable reference in the new workspace.
- Managed file bytes are included once per distinct hash. Choose **embed** to verify and copy linked files as managed data. Missing or changed sources stop that export. With embedding off, linked assets retain the filename, hash and references but require relinking. No source path grants access on the receiving device. Legacy metadata-only assets remain metadata-only.
- Bookmark cache images, generated indexes, extracted search text, private settings, search history, transient UI state and undo history are excluded. No external requests occur. Filenames, bookmark URLs, note bodies and other user-authored fields can still disclose private information.

## Binary layout

The format is an uncompressed stream with no arbitrary archive paths, symlinks, embedded SQL or compression expansion.

1. Eight bytes `56 4b 4d 1a 0d 0a 01 00`. The last two bytes are the little-endian version.
2. Manifest as one frame. Each frame is a little-endian unsigned 32-bit byte count followed by exactly that many UTF-8 JSON bytes. The manifest contains `version` (1), `workspace` (source ID), `title`, `board` (ID or null) and `embed` (boolean).
3. Typed record frames, followed by a zero-length terminator. Each object contains a single snake-case record key with an ordered tuple value. The authoritative field types and export order live in [records.rs](../src-tauri/src/storage/portable/records.rs). Workspace comes first, followed by parent containers before children, entities before references and endpoints before wires. The asset records form the inventory. Each holds ID, legacy digest, bytes, media type, timestamps, optional filename and SHA-256, and linked flag. IDs are 32 lowercase hexadecimal characters.
4. Raw embedded objects concatenated in ascending lowercase SHA-256 hex order. Each distinct hash occupies its declared byte count exactly once. A linked record omitted by policy remains unresolved even if a managed object shares the same bytes.
5. The final 32 raw bytes are SHA-256 of everything preceding the footer. Additional bytes are invalid.

Limits are 64 GiB per package, 2 GiB framed records, 1 MiB per frame, 1,000,000 records and 100,000 asset rows. Document, placement, hierarchy and annotation validators enforce their smaller domain limits. File I/O uses 128 KiB blocks. The in-memory inventory scales with unique assets. Budget free space for staged records, embedded bytes, SQLite growth and WAL.

## Restore guarantees

Inspection checks framing, inventory, version and both checksum layers. Import repeats these checks from the same file handle, comparing the checksum approved in the preview. Record bytes spool privately and verified objects go into a fresh, unregistered workspace directory. One SQLite transaction validates and writes the domain records under a fresh workspace ID. Other IDs use a per-import random salt and stable remapping so repeated references still share one entity. Search, mention and spatial triggers rebuild projections. Record errors and cancellation before commit roll back the import.

A locked receipt and matching directory marker distinguish incomplete imports from committed or unrelated files. On startup, recovery checks the database before removing abandoned staged objects. The machine never needs to execute or unpack transferred files.

Phase 15 can reuse the reader, bounded validation and staging. An exact installation restore would additionally require settings policy, explicit identity retention, version and retention rules, and a separate overwrite and recovery protocol.
