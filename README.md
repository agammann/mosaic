# Mosaic

Mosaic traces declared creative sources and derivatives to files in a local game or book export. It produces printable HTML credits and a JSON report with file hashes, missing outputs, unmapped files and evidence warnings. Its evidence covers supplied declarations and file identity. Review credits, permissions and license requirements separately.

**[Follow the credits for one illustration](https://project-demos.alx21.chatgpt.site/mosaic/)** · [Demo source](https://github.com/agammann/mosaic/blob/main/docs/try-it.html)

In the [fictional Moon garden export](examples/manifest.json), `art.txt` credits both the cropped illustration and its original. Change their shared `license.txt` and the HTML report flags **both credits** together.

Requires Node.js 20 or later. Run from this directory using Node's built-in modules. All scanning takes place locally.

```sh
node --test
node mosaic.mjs examples/manifest.json examples/game game game-credits examples/source
```

The game sample prints `2 files, 2 credited assets, 2 warnings`. Both warnings are intentional. Under **Needs review** in `game-credits.html`, expect these entries.

- `missing-expected-hash: art.txt` means the manifest omits the expected SHA-256 for this export.
- `unmapped: unknown.txt` means the game includes a file with no entry in the manifest.

The book sample uses the same manifest.

```sh
node mosaic.mjs examples/manifest.json examples/book book book-credits examples/source
```

Each successful scan prints the JSON and HTML filenames and a summary with the warning count. Open the generated HTML in a browser to review or print the credits. Each HTML warning includes a suggested remedy. The JSON contains file SHA-256 hashes, transitive source IDs and matching `warnings` and `remedies` arrays in the same order. Exit status 0 means the scan completed. Review the warning list even when it completes successfully. Both adapters scan all regular files in the supplied directory, and the book adapter also carries declared page labels. Packed games, PDFs, archives, thumbnails, SQLite, embedded metadata and automatic REUSE imports are outside this workflow.

Choose a new report prefix outside both input directories. Mosaic reserves both report names before writing and attempts to remove its own reservations after a write failure. Keep the directories stable while scanning and writing reports.

## Manifest

Save the manifest as UTF-8 JSON. Use unique, nonblank strings for asset IDs and an array of parent IDs for `derived_from` when present. Supply hashes as strings. `assets` list stable IDs, title, creator, source URL, an SPDX license expression where available, and evidence description. Blank or non-text creator, URL, license and evidence fields produce an incomplete-evidence warning. Mosaic records these values as declarations and leaves SPDX and REUSE validation to separate checks.

Set `source_path` and `evidence_path` to regular files relative to the source directory. Supply their expected hashes in `sha256` and `evidence_sha256`. A missing file, a directory in place of a file, or an absent or mismatched hash appears in the warning list. `outputs` maps exact slash-separated export paths to asset IDs, expected output `sha256` and an optional book page label. Keep paths within the selected roots and use regular paths without symlinks. Concurrent changes are outside the scan guarantees.

Mosaic credits the assets and ancestors associated with shipped files. The synthetic sample deliberately omits the expected output hash. Its declared source fixtures keep the pinned bytes across checkout settings. Matching hashes cover only byte identity. Verify attribution and license requirements separately.

## Related tools

Related projects include [Godot License Tracker](https://github.com/stesim/godot-license-tracker), [REUSE](https://reuse.readthedocs.io/en/latest/readme.html) and [Bynder/MONA](https://marketplace.bynder.com/en-US/apps/460204/mona).

MIT licensed; examples are synthetic.
