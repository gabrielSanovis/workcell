import { isRecord, list, type Loose, readJsonFile, s, writeJsonFile } from './common.js';

/**
 * What the person answered in this session about each review by steps (`<session>.reviews.json`, spec 009,
 * contracts/guards.md#tools). The hook sees the question and not the answer: a step that ran after its
 * question was accepted, and one that did not run says nothing.
 */

/** A step of a review: the `id` of the write, and the key of the step. */
export interface ReviewStepId {
  write: string;
  step: string;
}

interface Answers {
  /** The last question, still without an answer. */
  asked?: ReviewStepId;
  /** The writes of which a step ran after its question. */
  accepted: string[];
}

function read(path: string): Answers {
  const saved: Loose = readJsonFile(path);
  const accepted = list(saved?.accepted).map(s);
  return isRecord(saved?.asked) ? { asked: { write: s(saved.asked.write), step: s(saved.asked.step) }, accepted } : { accepted };
}

export const wasAccepted = (path: string, write: string | undefined): boolean => write !== undefined && read(path).accepted.includes(write);

/** The person is being asked about this step. */
export function questionAsked(path: string, asked: ReviewStepId): void {
  writeJsonFile(path, { ...read(path), asked });
}

/** A step goes out without a question: the last one was refused, and what runs now does not answer it. */
export function questionDropped(path: string): void {
  const { asked, accepted } = read(path);
  if (asked) writeJsonFile(path, { accepted });
}

/** The step ran, or failed. It answers the question only when it ran and is the one asked about. */
export function stepReturned(path: string, step: ReviewStepId | undefined): void {
  const { asked, accepted } = read(path);
  if (!asked) return;
  const isAnswer = step !== undefined && step.write === asked.write && step.step === asked.step;
  writeJsonFile(path, { accepted: isAnswer ? [...new Set([...accepted, asked.write])] : accepted });
}
