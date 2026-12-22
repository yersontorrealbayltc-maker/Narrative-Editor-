import type { NarrativeProject } from '../types';

/**
 * Interfaces extensibles para la Fase 5 (Narrative Intelligence Engine)
 * y Fase 6 (Plugin Manager). No simulan resultados: definen los contratos
 * formales para futuras implementaciones locales o con autorización explícita.
 */

export type NarrativeStage =
  | 'hook'
  | 'problem'
  | 'context'
  | 'development'
  | 'demonstration'
  | 'conclusion'
  | 'call_to_action';

export interface TranscriptSegment {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  confidence?: number;
}

export interface NarrativeRecommendation {
  id: string;
  module: 'script' | 'hook' | 'rhythm' | 'visual' | 'adaptation';
  detectedAtSec: number;
  endSec?: number;
  whatDetected: string;
  recommendation: string;
  rationale: string;
  expectedOutcome: string;
  limitations: string;
  requiresUserApproval: true;
}

export interface NarrativeIntelligenceEngine {
  readonly id: string;
  readonly requiresNetwork: boolean;
  analyzeProject(project: NarrativeProject): Promise<NarrativeRecommendation[]>;
}

export type PluginPermission =
  | 'read:timeline'
  | 'write:effects'
  | 'read:media_metadata'
  | 'network:explicit_consent';

export interface PluginManifest {
  id: string;
  name: string;
  author: string;
  version: string;
  minAppVersion: string;
  license: string;
  permissions: PluginPermission[];
  dependencies: string[];
}

export interface PluginRegistry {
  listInstalled(): PluginManifest[];
  hasPermission(pluginId: string, permission: PluginPermission): boolean;
}
