import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { StorageAdapter } from '../storage/storageAdapter.js';
import type {
  AnalystRecommendation,
  RecommendationStatus,
} from '../../src/types/recommendation.js';
import { PortfolioRepo } from './portfolioRepo.js';

export const createRecommendationSchema = z.object({
  profileId: z.string().min(1).max(128).optional(),
  ticker: z.string().trim().max(32).optional(),
  action: z.enum([
    'BUY_MORE',
    'HOLD',
    'TRIM',
    'REBALANCE',
    'TAX_HARVEST',
    'RISK_ALERT',
    'THESIS_NOTE',
  ]),
  title: z.string().trim().min(1).max(200),
  rationale: z.string().trim().min(1).max(8000),
  targetWeightPct: z.number().min(0).max(100).optional(),
  confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
  horizon: z.enum(['SHORT', 'MEDIUM', 'LONG_TERM']).default('LONG_TERM'),
  metricsSnapshot: z.record(z.union([z.number(), z.string()])).optional(),
  source: z.string().trim().min(1).max(80).default('api'),
});

export const updateRecommendationStatusSchema = z.object({
  status: z.enum(['OPEN', 'ACKNOWLEDGED', 'APPLIED', 'DISMISSED']),
});

export class RecommendationService {
  static async list(
    storage: StorageAdapter,
    userId: string,
    filters?: {
      profileId?: string;
      status?: RecommendationStatus;
      ticker?: string;
    }
  ): Promise<AnalystRecommendation[]> {
    const { data } = await PortfolioRepo.load(storage, userId);
    let items = data.recommendations;

    if (filters?.profileId && filters.profileId !== 'consolidated') {
      items = items.filter((r) => r.profileId === filters.profileId);
    }
    if (filters?.status) {
      items = items.filter((r) => r.status === filters.status);
    }
    if (filters?.ticker) {
      const needle = filters.ticker.trim().toUpperCase();
      items = items.filter((r) => r.ticker?.toUpperCase() === needle);
    }

    return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  static async createBatch(
    storage: StorageAdapter,
    userId: string,
    rawItems: Array<z.input<typeof createRecommendationSchema>>
  ): Promise<{ created: AnalystRecommendation[]; revision: number }> {
    const { data } = await PortfolioRepo.load(storage, userId);
    const defaultProfileId =
      data.profiles.find((p) => p.isDefault)?.id || data.profiles[0]?.id || 'profile_default';

    const now = new Date().toISOString();
    const created: AnalystRecommendation[] = [];

    for (const raw of rawItems) {
      const parsed = createRecommendationSchema.parse(raw);
      const rec: AnalystRecommendation = {
        id: `rec_${randomUUID()}`,
        profileId: parsed.profileId || defaultProfileId,
        ticker: parsed.ticker ? parsed.ticker.toUpperCase() : undefined,
        action: parsed.action,
        title: parsed.title,
        rationale: parsed.rationale,
        targetWeightPct: parsed.targetWeightPct,
        confidence: parsed.confidence,
        horizon: parsed.horizon,
        metricsSnapshot: parsed.metricsSnapshot,
        source: parsed.source,
        status: 'OPEN',
        createdAt: now,
        updatedAt: now,
      };
      created.push(rec);
    }

    const updatedList = [...created, ...data.recommendations].slice(0, 500);
    const meta = await PortfolioRepo.save(
      storage,
      userId,
      { recommendations: updatedList },
      { mergeExistingCounts: true }
    );

    return { created, revision: meta.revision };
  }

  static async updateStatus(
    storage: StorageAdapter,
    userId: string,
    id: string,
    status: RecommendationStatus
  ): Promise<{ recommendation: AnalystRecommendation | null; revision: number }> {
    const { data, meta } = await PortfolioRepo.load(storage, userId);
    const idx = data.recommendations.findIndex((r) => r.id === id);
    if (idx === -1) {
      return { recommendation: null, revision: meta?.revision ?? 0 };
    }

    const updated: AnalystRecommendation = {
      ...data.recommendations[idx],
      status,
      updatedAt: new Date().toISOString(),
    };

    const nextList = [...data.recommendations];
    nextList[idx] = updated;

    const nextMeta = await PortfolioRepo.save(
      storage,
      userId,
      { recommendations: nextList },
      { mergeExistingCounts: true }
    );

    return { recommendation: updated, revision: nextMeta.revision };
  }

  static async remove(
    storage: StorageAdapter,
    userId: string,
    id: string
  ): Promise<{ deleted: boolean; revision: number }> {
    const { data, meta } = await PortfolioRepo.load(storage, userId);
    const nextList = data.recommendations.filter((r) => r.id !== id);
    if (nextList.length === data.recommendations.length) {
      return { deleted: false, revision: meta?.revision ?? 0 };
    }

    const nextMeta = await PortfolioRepo.save(
      storage,
      userId,
      { recommendations: nextList },
      { mergeExistingCounts: true }
    );

    return { deleted: true, revision: nextMeta.revision };
  }
}
