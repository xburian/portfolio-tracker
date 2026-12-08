export type RecommendationAction =
  | 'BUY_MORE'
  | 'HOLD'
  | 'TRIM'
  | 'REBALANCE'
  | 'TAX_HARVEST'
  | 'RISK_ALERT'
  | 'THESIS_NOTE';

export type RecommendationConfidence = 'LOW' | 'MEDIUM' | 'HIGH';
export type RecommendationHorizon = 'SHORT' | 'MEDIUM' | 'LONG_TERM';
export type RecommendationStatus = 'OPEN' | 'ACKNOWLEDGED' | 'APPLIED' | 'DISMISSED';

export interface AnalystRecommendation {
  id: string;
  profileId: string;
  ticker?: string;
  action: RecommendationAction;
  title: string;
  rationale: string;
  targetWeightPct?: number;
  confidence: RecommendationConfidence;
  horizon: RecommendationHorizon;
  metricsSnapshot?: Record<string, number | string>;
  source: string;
  status: RecommendationStatus;
  createdAt: string;
  updatedAt: string;
}
