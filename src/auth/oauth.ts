// Создавать только после серверной проверки личности в MAX.
export interface OAuthStateStore {
  issue(verifiedMaxId: string): Promise<string>;
  // Атомарно погасить state. Вернуть MAX ID только для действующего state.
  consume(state: string): Promise<string | null>;
}
