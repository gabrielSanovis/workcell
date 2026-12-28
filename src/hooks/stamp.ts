import { BrokenBlock, stampBlock } from '../lote/blocks.js';
import { isRecord, type Loose, s } from './common.js';

/** Where the stamp goes in the call of a write: at the end of its text, or in the station's block. */

/** An argument that is an object, or an object as JSON text; `null` with text that is not JSON. */
export function toCallObject(value: unknown): Loose {
  if (typeof value === 'string' && /^\s*\{/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

/** Appends the stamp to the tool's text field; returns `false` when there is nowhere to put it. */
export function addStamp(toolInput: Loose, write: Loose, stamp: string): boolean {
  if (!isRecord(toolInput)) return false;
  // A tool with no text at all (GitHub labels or dependencies) goes without a stamp: the adapter
  // declares no textField, and the batch's comment carries the stamp.
  if (write.textField === undefined) return true;
  const field = s(write.textField);
  if (field === '') return false;
  if (write.jsonContainer) return addStampInJson(toolInput, field, stamp);
  const current = s(toolInput[field]);
  toolInput[field] = current === '' ? stamp.trimStart() : current + stamp;
  return true;
}

function addStampInJson(toolInput: Loose, field: string, stamp: string): boolean {
  const dot = field.indexOf('.');
  if (dot < 0) return false;
  const container = field.slice(0, dot);
  const leaf = field.slice(dot + 1);
  const raw = toolInput[container];
  const isText = typeof raw === 'string';
  const fields = isText ? toCallObject(raw) : raw;
  if (!isRecord(fields) || s(fields[leaf]) === '') return false;
  fields[leaf] = s(fields[leaf]) + stamp;
  if (isText) toolInput[container] = JSON.stringify(fields);
  return true;
}

/** The stamp of a write of a forge: in the body of a pull request, inside the station's block. `false` when the block is not whole. */
export function addForgeStamp(args: Loose, write: Loose, station: string, stamp: string): boolean {
  const field = s(write.textField);
  if (write.args?.[field] !== 'block') return addStamp(args, write, stamp);
  try {
    args[field] = stampBlock(s(args[field]), station, stamp);
    return true;
  } catch (e) {
    if (e instanceof BrokenBlock) return false;
    throw e;
  }
}
