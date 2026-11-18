export interface DatabaseHealth {
  checkConnection(): Promise<void>;
}

export function createHealthService(database: DatabaseHealth) {
  return {
    async readiness() {
      try {
        await database.checkConnection();
        return { ready: true as const };
      } catch {
        return { ready: false as const };
      }
    },
  };
}
