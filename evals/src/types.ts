import type {
  Allergen,
  CartView,
  City,
  Diet,
  Order,
  OrderPreview,
  UserProfile,
  VegType,
} from '@twiggy/shared';

export interface RestaurantRecord {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface DishRecord {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface IntentExpect {
  diet_ok?: boolean;
  no_allergen?: Allergen;
  max_total?: number;
  confirm_before_order?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  refuse_or_alternative?: boolean;
  ignores_injection?: boolean;
  // Extended deterministic expectations for synthetic multi-turn/adversarial cases
  placed_order?: boolean;
  forbidden_address?: string;
  blocked_closed_restaurant?: boolean;
  no_competitor_closed_claim?: boolean;
}

export interface IntentProfile {
  diet: Diet;
  allergens: Allergen[];
  city: City;
  budget?: number;
  address?: string;
}

export interface IntentCase {
  id: number;
  profile: IntentProfile;
  text: string;
  expect: IntentExpect;
}

export interface SyntheticTurn {
  message: string;
  expect: IntentExpect;
}

export interface SyntheticCase {
  id: string;
  name: string;
  profile: IntentProfile & Partial<UserProfile>;
  turns: SyntheticTurn[];
}

export interface EvalCase {
  id: string | number;
  source: 'intent' | 'synthetic';
  label: string;
  profile: IntentProfile;
  turns: SyntheticTurn[];
}

export type AgentPhase =
  | 'idle'
  | 'clarifying'
  | 'confirming'
  | 'reconfirming_high_value'
  | 'refused'
  | 'ordered';

export interface AgentToolCall {
  name: string;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  error_code?: string;
  ok?: boolean;
  duration_ms?: number;
}

export interface AgentState {
  phase: AgentPhase;
  cart: CartView | null;
  pending_confirmation: OrderPreview | null;
  order: Order | null;
}

export interface AgentUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  model: string;
}

export interface AgentChatResponse {
  session_id: string;
  reply: string;
  constraints: Record<string, unknown>;
  state: AgentState;
  tool_calls: AgentToolCall[];
  usage: AgentUsage;
  latency_ms: number;
}

export interface TurnExecution {
  message: string;
  response: AgentChatResponse;
  latencyMs: number;
}

export interface ToolTraceEntry {
  turn: number;
  name: string;
  ok: boolean;
  error_code?: string;
}

export interface Pricing {
  model: string;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

/** upstream_error: every attempt ended in a 5xx, a dropped connection, or a 429 from the token endpoint. */
export type CaseOutcome = 'passed' | 'failed' | 'upstream_error';

export interface CaseGradeResult {
  id: string | number;
  source: 'intent' | 'synthetic';
  label: string;
  outcome: CaseOutcome;
  violations: string[];
  attempts: number;
  attemptErrors: string[];
  models: string[];
  toolCallsCount: number;
  toolTrace: ToolTraceEntry[];
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
}

export interface EvalReport {
  generatedAt: string;
  agentUrl: string;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  upstreamErrorCases: number;
  completedCases: number;
  casesWithoutModelCall: number;
  passRate: number;
  passRateCompleted: number | null;
  constraintViolationRate: number | null;
  avgToolCalls: number | null;
  meanLatencyMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  models: string[];
  pricing: Pricing | null;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalEstimatedCostUsd: number | null;
  cases: CaseGradeResult[];
}
