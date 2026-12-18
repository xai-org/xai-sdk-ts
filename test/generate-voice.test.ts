import { describe, expect, it } from "vitest";
import { collectModelIds, collectVoiceIds } from "../scripts/generate-voice.mjs";

const FIXTURE_URL = "https://docs.example.test/text-to-speech";

describe("collectVoiceIds", () => {
  it("extracts sorted, deduplicated voice IDs scoped to the Voices section", () => {
    const html = `
      <h2 id="request-body"><a href="#request-body">Request body</a></h2>
      <table>
        <thead><tr><th>Parameter</th><th>Type</th></tr></thead>
        <tbody>
          <tr><td>eve</td><td>string</td></tr>
          <tr><td>before-decoy</td><td>string</td></tr>
        </tbody>
      </table>
      <h2 id="voices" class="heading"><a href="#voices">Voices</a></h2>
      <table>
        <thead><tr><th>Voice</th><th>Tone</th></tr></thead>
        <tbody>
          <tr><td class="font-mono">carina</td><td>Warm</td></tr>
          <tr><td><span>eve</span></td><td>Balanced</td></tr>
          <tr><td>ara</td><td>Bright</td></tr>
          <tr><td>carina</td><td>Duplicate</td></tr>
          <tr><th colspan="2">Row with no td is ignored</th></tr>
        </tbody>
      </table>
      <h3 id="custom-voices"><a href="#custom-voices">Custom voices</a></h3>
      <table>
        <tbody>
          <tr><td>eve</td><td>Outside Voices</td></tr>
          <tr><td>after-decoy</td><td>Outside Voices</td></tr>
        </tbody>
      </table>
    `;

    expect(collectVoiceIds(html, FIXTURE_URL)).toEqual(["ara", "carina", "eve"]);
  });

  it("supports the legacy strong/code voice table markup under a Voices heading", () => {
    const html = `
      <h2>Voices</h2>
      <table>
        <tbody>
          <tr><td><strong><code>rex</code></strong></td><td>Deep</td></tr>
          <tr><td><strong><code>eve</code></strong></td><td>Default</td></tr>
          <tr><td><strong><code>ara</code></strong></td><td>Warm</td></tr>
        </tbody>
      </table>
    `;

    expect(collectVoiceIds(html, FIXTURE_URL)).toEqual(["ara", "eve", "rex"]);
  });

  it("decodes HTML entities, collapses whitespace, and lowercases cell text", () => {
    const html = `
      <h2>Voices</h2>
      <table>
        <tbody>
          <tr><td>&nbsp;Eve&nbsp;</td><td>Default</td></tr>
          <tr><td>\n  <span>&#160;Carina&#x20;</span>\t</td><td>Warm</td></tr>
          <tr><td>Ara&#45;1</td><td>Decimal entity</td></tr>
          <tr><td>Rex&#x2d;2</td><td>Hex entity</td></tr>
        </tbody>
      </table>
    `;

    expect(collectVoiceIds(html, FIXTURE_URL)).toEqual(["ara-1", "carina", "eve", "rex-2"]);
  });

  it("parses a table without tbody", () => {
    const html = `
      <h2>Voices</h2>
      <table>
        <thead><tr><th>Voice</th><th>Tone</th></tr></thead>
        <tr><td>eve</td><td>Default</td></tr>
        <tr><td>ara</td><td>Bright</td></tr>
      </table>
    `;

    expect(collectVoiceIds(html, FIXTURE_URL)).toEqual(["ara", "eve"]);
  });

  it("reads every table and every tbody under the Voices heading", () => {
    const html = `
      <h2>Voices</h2>
      <table>
        <tbody><tr><td>eve</td><td>Default</td></tr></tbody>
        <tbody><tr><td>ara</td><td>Bright</td></tr></tbody>
      </table>
      <table>
        <tbody><tr><td>rex</td><td>Deep</td></tr></tbody>
        <tbody><tr><td>carina</td><td>Warm</td></tr></tbody>
      </table>
    `;

    expect(collectVoiceIds(html, FIXTURE_URL)).toEqual(["ara", "carina", "eve", "rex"]);
  });

  it("throws when a body row has an unexpected first-cell value", () => {
    const html = `
      <h2>Voices</h2>
      <table>
        <tbody>
          <tr><td>eve</td><td>Default</td></tr>
          <tr><td>Not a Voice ID</td><td>Unexpected</td></tr>
        </tbody>
      </table>
    `;

    expect(() => collectVoiceIds(html, FIXTURE_URL)).toThrow(
      `unexpected voice ID "not a voice id" in ${FIXTURE_URL}`,
    );
  });

  it("throws when no Voices heading exists", () => {
    const html = `
      <h2>Overview</h2>
      <table>
        <tbody><tr><td><strong><code>eve</code></strong></td><td>Default</td></tr></tbody>
      </table>
    `;

    expect(() => collectVoiceIds(html, FIXTURE_URL)).toThrow(
      `no Voices heading found in ${FIXTURE_URL}`,
    );
  });

  it("throws when no table exists under the Voices heading", () => {
    const html = `
      <h2 id="voices">Voices</h2>
      <p>No table here.</p>
      <h2>Next section</h2>
      <table><tbody><tr><td>eve</td><td>Elsewhere</td></tr></tbody></table>
    `;

    expect(() => collectVoiceIds(html, FIXTURE_URL)).toThrow(
      `no table under the Voices heading in ${FIXTURE_URL}`,
    );
  });

  it("throws when the Voices table does not list the default voice eve", () => {
    const html = `
      <h2 id="voices">Voices</h2>
      <table>
        <thead><tr><th>Voice</th><th>Tone</th></tr></thead>
        <tbody>
          <tr><td>carina</td><td>Warm</td></tr>
          <tr><td>ara</td><td>Bright</td></tr>
        </tbody>
      </table>
    `;

    expect(() => collectVoiceIds(html, FIXTURE_URL)).toThrow(
      `voice table does not list the default voice eve in ${FIXTURE_URL}`,
    );
  });
});

describe("collectModelIds", () => {
  it("matches Model Selection heading case-insensitively", () => {
    const sentenceCase = [
      "## Model selection",
      "",
      "| Model | Description |",
      "| --- | --- |",
      "| `grok-voice-3.0` | Flagship voice model |",
      "| `grok-voice-2.0` | Previous generation |",
    ].join("\n");

    const titleCase = sentenceCase.replace("Model selection", "Model Selection");

    expect(collectModelIds(sentenceCase, FIXTURE_URL)).toEqual([
      "grok-voice-3.0",
      "grok-voice-2.0",
    ]);
    expect(collectModelIds(titleCase, FIXTURE_URL)).toEqual(["grok-voice-3.0", "grok-voice-2.0"]);
  });

  it("throws when no model table exists under Model Selection", () => {
    expect(() => collectModelIds("## Overview\n\nNo models here.", FIXTURE_URL)).toThrow(
      `no model table under "Model Selection" found in ${FIXTURE_URL}`,
    );
  });
});
