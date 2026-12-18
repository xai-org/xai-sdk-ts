#!/usr/bin/env node
/**
 * Writes src/generated/voice.ts from the Voice docs: the speech tags the REST reference lists
 * for `text`, the built-in voices in the text-to-speech guide's voice table, and the models in
 * the "Model Selection" tables of the speech-to-text and speech-to-speech guides.
 */

import { realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(fileURLToPath(new URL("..", import.meta.url)));
const OUT = path.join(ROOT, "src/generated/voice.ts");
const DOCS = "https://docs.grok.com/developers";
const SOURCES = {
  reference: `${DOCS}/rest-api-reference/inference/voice.md`,
  textToSpeech: `${DOCS}/model-capabilities/audio/text-to-speech`,
  speechToText: `${DOCS}/model-capabilities/audio/speech-to-text.md`,
  speechToSpeech: `${DOCS}/model-capabilities/audio/speech-to-speech.md`,
};
/**
 * Model IDs the docs no longer list but the API still accepts. Kept in the generated unions so
 * existing callers keep type-checking. Remove once the API rejects them.
 */
const LEGACY_MODELS = {
  transcription: ["grok-voice-transcribe-1.0"],
  realtime: ["grok-voice-think-fast-2.0"],
};
const UA = "Mozilla/5.0 (compatible; xai-sdk-ts/0.1)";

async function load(url) {
  const response = await fetch(url, {
    headers: { accept: "*/*", "user-agent": UA },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`GET ${url} failed: ${response.status} ${response.statusText}`);
  }
  return response.text();
}

function collectTags(markdown, url) {
  const line = markdown.split("\n").find((candidate) => candidate.includes("Supports inline speech tags"));
  const inline = [...(line ?? "").matchAll(/\\?\[([a-z]+(?:-[a-z]+)*)\\?\]/g)].map((match) => match[1]);
  const wrapping = [...(line ?? "").matchAll(/\\?<([a-z]+(?:-[a-z]+)*)>/g)].map((match) => match[1]);
  if (inline.length === 0 || wrapping.length === 0) {
    throw new Error(`no speech tags found in ${url}`);
  }
  return { inline, wrapping };
}

const HTML_ENTITIES = new Map([
  ["nbsp", " "],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

function decodeHtmlEntities(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex, dec, name) => {
    if (hex !== undefined) {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    }
    if (dec !== undefined) {
      const codePoint = Number.parseInt(dec, 10);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    }
    return HTML_ENTITIES.get(name.toLowerCase()) ?? match;
  });
}

function extractText(html) {
  return decodeHtmlEntities(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function findVoicesSections(html) {
  const sections = [];
  for (const heading of html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const title = extractText(heading[2]);
    if (!/^voices$/i.test(title)) continue;
    const rest = html.slice(heading.index + heading[0].length);
    const nextHeading = rest.search(/<h[1-6]\b/i);
    sections.push(nextHeading === -1 ? rest : rest.slice(0, nextHeading));
  }
  return sections;
}

function collectVoiceIdsFromTable(tableHtml, url) {
  const tbodies = [...tableHtml.matchAll(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/gi)].map(
    (match) => match[1],
  );
  const bodies =
    tbodies.length > 0
      ? tbodies
      : [
          tableHtml
            .replace(/<thead\b[^>]*>[\s\S]*?<\/thead>/gi, "")
            .replace(/<tfoot\b[^>]*>[\s\S]*?<\/tfoot>/gi, ""),
        ];
  const ids = [];
  for (const body of bodies) {
    for (const row of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const firstCell = row[1].match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
      if (!firstCell) continue;
      const id = extractText(firstCell[1]).toLowerCase();
      if (!/^[a-z0-9-]+$/.test(id)) {
        throw new Error(`unexpected voice ID ${JSON.stringify(id)} in ${url}`);
      }
      ids.push(id);
    }
  }
  return ids;
}

export function collectVoiceIds(html, url) {
  const sections = findVoicesSections(html);
  if (sections.length === 0) {
    throw new Error(`no Voices heading found in ${url}`);
  }
  const tables = sections.flatMap((section) =>
    [...section.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map((match) => match[1]),
  );
  if (tables.length === 0) {
    throw new Error(`no table under the Voices heading in ${url}`);
  }
  const ids = [];
  for (const table of tables) {
    ids.push(...collectVoiceIdsFromTable(table, url));
  }
  const uniqueIds = [...new Set(ids)].sort();
  if (!uniqueIds.includes("eve")) {
    throw new Error(`voice table does not list the default voice eve in ${url}`);
  }
  return uniqueIds;
}

export function collectModelIds(markdown, url) {
  const section = markdown.split(/^## /m).find((part) => /^model selection\b/i.test(part));
  const ids = [...(section ?? "").matchAll(/^\| `([^`]+)`\s*\|/gm)].map((match) => match[1]);
  if (ids.length === 0) {
    throw new Error(`no model table under "Model Selection" found in ${url}`);
  }
  return ids;
}

function withLegacy(ids, legacy) {
  return [...ids, ...legacy.filter((id) => !ids.includes(id))];
}

function tuple(values) {
  return `[\n${values.map((value) => `  ${JSON.stringify(value)},`).join("\n")}\n]`;
}

function union(values) {
  return values.map((value) => `  | ${JSON.stringify(value)}`).join("\n");
}

function render({ tags, voiceIds, transcriptionModels, realtimeModels }) {
  return `/**
 * Generated by \`pnpm generate:voice\`. Do not edit by hand.
 * Sources:
${Object.values(SOURCES).map((url) => ` * - ${url}`).join("\n")}
 */
export const INLINE_SPEECH_TAGS = ${tuple(tags.inline)} as const;

export const WRAPPING_SPEECH_TAGS = ${tuple(tags.wrapping)} as const;

export type InlineSpeechTags = [...typeof INLINE_SPEECH_TAGS];

export type WrappingSpeechTags = [...typeof WRAPPING_SPEECH_TAGS];

export type KnownVoiceId =
${union(voiceIds)};

/** Built-in voice IDs, plus any other string for custom voices and voices added after this SDK. */
export type VoiceId = KnownVoiceId | (string & {});

export type KnownTranscriptionModelId =
${union(transcriptionModels)};

/** Known transcription model IDs, plus any other string for models added after this SDK. */
export type TranscriptionModelId = KnownTranscriptionModelId | (string & {});

export type KnownRealtimeModelId =
${union(realtimeModels)};

/** Known realtime voice model IDs, plus any other string for models added after this SDK. */
export type RealtimeModelId = KnownRealtimeModelId | (string & {});
`;
}

async function main() {
  const [reference, textToSpeech, speechToText, speechToSpeech] = await Promise.all(
    Object.values(SOURCES).map(load),
  );
  const generated = {
    tags: collectTags(reference, SOURCES.reference),
    voiceIds: collectVoiceIds(textToSpeech, SOURCES.textToSpeech),
    transcriptionModels: withLegacy(
      collectModelIds(speechToText, SOURCES.speechToText),
      LEGACY_MODELS.transcription,
    ),
    realtimeModels: withLegacy(
      collectModelIds(speechToSpeech, SOURCES.speechToSpeech),
      LEGACY_MODELS.realtime,
    ),
  };
  await writeFile(OUT, render(generated));
  console.error(
    `wrote ${generated.tags.inline.length + generated.tags.wrapping.length} speech tags, ${generated.voiceIds.length} voices, ${generated.transcriptionModels.length} transcription models, and ${generated.realtimeModels.length} realtime models to src/generated/voice.ts`,
  );
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isEntryPoint()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
