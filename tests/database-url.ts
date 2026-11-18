/** Integration tests must never initialize a normal application database. */
export function getTestDatabaseUrl() {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) return undefined;
  const name = decodeURIComponent(new URL(value).pathname.slice(1));
  if (!/(?:^|_)(?:test|ci)(?:_|$)/.test(name)) {
    throw new Error('TEST_DATABASE_URL must name a dedicated database containing a test or ci name segment');
  }
  return value;
}
