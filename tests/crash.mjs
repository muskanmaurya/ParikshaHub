import shared from '@parikshahub/shared'
const c = shared.settings.parse(JSON.parse(process.argv[2]))
await shared.supervise(process.env.AMQP_URL, new AbortController().signal, (conn, signal, fail) =>
  shared.consume(conn, c, async event => {
    process.send(event.eventId)
    await new Promise(() => {}) // Parent sends SIGKILL before commit or acknowledgement.
  }, signal, fail))
