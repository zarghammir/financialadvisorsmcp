# Notice

## Twenty

This project builds on [Twenty](https://github.com/twentyhq/twenty), an open source CRM by Twenty.com, PBC.

- The apps in `packages/twenty-apps` start from Twenty's MIT-licensed app template. They use the MIT-licensed `twenty-sdk`, `twenty-client-sdk` and `twenty-ui`. Twenty's copyright notice stays in `LICENSE`, as the MIT licence requires.
- Twenty itself is not in this repo. Most of Twenty is under AGPL-3.0, and some files, marked in their first line, are under a commercial licence. None of that code is copied here. These apps work with a Twenty server that you get from Twenty under Twenty's own licence terms.
- Twenty is a trademark of Twenty.com, PBC. This project is not affiliated with Twenty.com, PBC and is not endorsed by it.

## Third-party software

| Package | Licence |
| --- | --- |
| pdf-lib, uuid, react, react-dom, oxlint | MIT |
| pdfjs-dist, typescript | Apache-2.0 |
| pillow | HPND |
| numpy, pypdf | BSD-3-Clause |
| pdfplumber | MIT |
| pypdfium2, rapidocr, cryptography | Apache-2.0 or BSD |

`vendor/no-canvas` is an empty stand-in written for this repo (MIT). Each package keeps its own licence. Check the licence of a package version before you ship it.

## Data

The sample people and documents in tests and docs are made up. Do not add real client data to tests, docs or screenshots.
