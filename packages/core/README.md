# @cut/core

The shared HyperFrames composition model: types, the HTML generator, the timing compiler, and the browser runtime.

Most people should use the [CLI](https://hyperframes.heygen.com/developers/cli), [Studio](https://hyperframes.heygen.com/studio) or the [SDK](https://hyperframes.heygen.com/sdk/quickstart). Install Core when you generate composition HTML, compile projects, or build tooling on the shared types.

## Install

```bash
npm install @cut/core @cut/parsers
```

## Usage

Read the clips out of a composition and generate a fresh one from them. The parser needs a DOM; in Node, install the one HyperFrames uses:

```ts
import { generateHyperframesHtml, parseHtml } from "@cut/core";
import { DOMParser } from "@cut/parsers/linkedom";

globalThis.DOMParser ??= DOMParser;

const { elements } = parseHtml(html);
const output = generateHyperframesHtml(elements, 5, { compositionId: "my-video" });
```

`generateHyperframesHtml` emits authored CSS and animation code as is: only pass inputs you wrote or trust.

## API

| Import                                   | Use it for                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------- |
| `@cut/core`                      | Types, `parseHtml`, `generateHyperframesHtml`, `getVariables`, frame adapters |
| `@cut/core/compiler`             | `compileHtml`, `bundleToSingleHtml`, `validateHyperframeHtmlContract`         |
| `@cut/core/variables`            | Variable declarations and validation                                          |
| `@cut/core/composition-contract` | Composition contract helpers                                                  |
| `@cut/core/runtime`              | The prebuilt browser runtime script                                           |

Parsing and linting have their own packages, [`@cut/parsers`](https://hyperframes.heygen.com/packages/parsers) and [`@cut/lint`](https://hyperframes.heygen.com/packages/lint). Core re-exports them for older imports; `@cut/core/lint` is deprecated.

## Documentation

[hyperframes.heygen.com/packages/core](https://hyperframes.heygen.com/packages/core)
