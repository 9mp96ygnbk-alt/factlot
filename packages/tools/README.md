# @factlot/tools

**The FactLot Commercial Real Estate (CRE) AI tool catalog for Houston (HCAD) and US property workflows.**

Exposes 45 core deterministic CRE tools (26 calculators, rules pack, 6 FactLot ID tools, fact validation, document tools, and lease comp tools) plus registry tools answering from a FactLot registry database or the hosted Greater Houston / US service at `https://api.factlot.com`. Every tool ships with native definitions for **Claude (Anthropic)**, **OpenAI (Chat & Responses)**, **Google Gemini**, **Amazon Bedrock**, **Mistral**, and **OpenAPI 3.1/3.0**, with one unified `runTool` dispatcher.

- **Website:** [https://factlot.com](https://factlot.com)
- **Greater Houston CRE & HCAD:** [https://factlot.com/houston/](https://factlot.com/houston/)
- **Live OpenAPI 3.1 Spec:** [https://api.factlot.com/openapi.json](https://api.factlot.com/openapi.json)
- **Hosted MCP Endpoint:** `https://api.factlot.com/mcp`

## Install

```bash
npm install @factlot/tools
```

## Example

```ts
import {
  anthropicTools,
  openaiChatTools,
  openaiResponsesTools,
  geminiTools,
  bedrockConverseToolConfig,
  openApi31,
  runTool,
} from "@factlot/tools";

const outcome = runTool("calc_debt_sizing", {
  noi: 1_000_000,
  value: 15_000_000,
  rate_annual: 0.06,
  amortization_years: 30,
  max_ltv: 0.65,
});
// { ok: true, result: { value, formula, steps, warnings, provenance } }
// | { ok: false, error: { error, message, issues } }
```

Part of [FactLot](https://factlot.com) ([GitHub](https://github.com/9mp96ygnbk-alt/factlot) · [FactLease](https://factlease.com)).

License: MIT
