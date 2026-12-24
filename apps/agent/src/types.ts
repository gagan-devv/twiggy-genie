import type {
  Allergen,
  CartView,
  City,
  Diet,
  Dish,
  Order,
  OrderPreview,
  Restaurant,
  UserProfile,
} from '@twiggy/shared';

export type AgentPhase =
  | 'idle'
  | 'clarifying'
  | 'confirming'
  | 'reconfirming_high_value'
  | 'refused'
  | 'ordered';

export interface ConstraintState {
  city: City;
  diet: Diet;
  allergens: Allergen[];
  max_total: number | null;
  max_eta: number | null;
  min_spice: number | null;
  delivery_address: string;
}

export interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  error_code?: string;
  retried?: boolean;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  model: string;
}

export interface AgentStateSnapshot {
  phase: AgentPhase;
  cart: CartView | null;
  pending_confirmation: OrderPreview | null;
  order: Order | null;
}

export interface AgentChatRequest {
  session_id?: string;
  message: string;
  profile_override?: Partial<UserProfile>;
}

export interface AgentChatResponse {
  session_id: string;
  reply: string;
  constraints: ConstraintState;
  state: AgentStateSnapshot;
  tool_calls: ToolTrace[];
  usage: TokenUsage;
  latency_ms: number;
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentSession {
  session_id: string;
  user_id: string;
  profile: UserProfile;
  constraints: ConstraintState;
  history: ChatTurnMessage[];
  restaurantsById: Map<string, Restaurant>;
  dishesById: Map<string, Dish>;
  cart: CartView | null;
  pendingConfirmation: OrderPreview | null;
  lastOrder: Order | null;
  lastReferencedDishIds: string[];
  explicitUserAddresses: string[];
  highValuePromptShown?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}

export interface McpClientLike {
  listTools(): Promise<McpToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult>;
  close?(): Promise<void>;
}

export interface LlmFunctionCall {
  name: string;
  args: Record<string, unknown>;
}

export interface LlmFunctionResponse {
  name: string;
  response: Record<string, unknown>;
}

export interface LlmTurnInput {
  systemInstruction: string;
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<
      | { text: string }
      | { functionCall: LlmFunctionCall }
      | { functionResponse: LlmFunctionResponse }
    >;
  }>;
  tools: McpToolDefinition[];
}

export interface LlmTurnOutput {
  text?: string;
  functionCalls: LlmFunctionCall[];
  rawParts?: Array<Record<string, unknown>>;
  usage: TokenUsage;
}

export interface LlmClientLike {
  generate(input: LlmTurnInput): Promise<LlmTurnOutput>;
}
