import fs from "node:fs";
import path from "node:path";
import {
  SourcesInputFileSchema,
  type Passage,
  type Source,
  type SourcesInputFile,
} from "./contracts.ts";
import { SIMILARITY_DEFAULTS } from "./constants.ts";
import { readJsonFile, readTextFile } from "./utils/fs.ts";
import { formatPassageId, formatSourceId } from "./utils/ids.ts";
import {
  buildShingles,
  computeJaccardSimilarity,
  normalizeForSimilarity,
  sha256Short,
  splitParagraphs,
  tokenizeByWhitespace,
} from "./utils/text.ts";
import { deriveOriginIdFromUrl, normalizeUrl } from "./utils/url.ts";

export interface LoadedPreviousScript {
  fileName: string;
  filePath: string;
  content: string;
  paragraphs: string[];
}
