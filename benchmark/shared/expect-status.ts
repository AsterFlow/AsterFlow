/**
 * Sends one request before a pipeline benchmark is registered and checks its status, so a
 * broken setup fails the run and its error path is never timed as if it were the route.
 *
 * @param name - Benchmark name, for the error message.
 * @param send - Performs the request exactly as the benchmark does.
 * @param status - Expected status.
 * @throws Error when the response is missing or has another status.
 */
export async function expectStatus(name: string, send: () => Promise<Response | undefined>, status = 200): Promise<void> {
  const response = await send()
  if (response?.status === status) return
  throw new Error(`Benchmark "${name}" expected status ${status}, got ${response ? `${response.status}: ${await response.text()}` : 'no response'}`)
}
