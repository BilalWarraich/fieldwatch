export * from './roles';
export * from './workflow';
export * from './schemas';
export * from './types';

export function observationRef(number: number): string {
  return `OBS-${number}`;
}
