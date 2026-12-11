/**
 * Every script returns one JSON-encoded string. Drivers only have to forward
 * the raw `EVAL` reply; the store owns decoding.
 *
 * Keys are passed as `KEYS` and dynamic message/lease keys are built from the
 * prefixes in `ARGV`. Give the store a hash-tagged prefix such as `{arona}:`
 * when Redis Cluster must keep the whole session in one slot.
 */

/** Create one record, its active index entry and its message index. */
export const createScript = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return cjson.encode({ status = 'exists' })
end
local ttl = tonumber(ARGV[3])
redis.call('SET', KEYS[1], ARGV[2])
if ttl > 0 then
  redis.call('PEXPIRE', KEYS[1], ttl)
end
redis.call('ZADD', KEYS[2], 0, ARGV[1])
if ARGV[5] ~= '' then
  local messageKey = ARGV[4] .. ARGV[5]
  redis.call('SET', messageKey, ARGV[1])
  if ttl > 0 then
    redis.call('PEXPIRE', messageKey, ttl)
  end
end
return cjson.encode({ status = 'ok' })
`;

/**
 * Compare-and-set one record by its internal revision.
 *
 * `ARGV[2]` is the caller's expected session version, or `''` when the
 * mutation does not depend on the interaction version (attach). `ARGV[5]` is
 * the lease owner, or `''` when the write is not leased. `ARGV[10]` is `'0'`
 * only for `close`, which must also close a logically expired record. The lease
 * check and the write commit in the same script.
 */
export const casScript = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return cjson.encode({ status = 'missing' })
end
local record = cjson.decode(raw)
if tonumber(record.rev) ~= tonumber(ARGV[1]) then
  return cjson.encode({ status = 'retry' })
end
if ARGV[10] ~= '0' then
  if record.session.status == 'closed' then
    return cjson.encode({ status = 'closed' })
  end
  local expiresAt = record.session.expiresAt
  if expiresAt and tonumber(expiresAt) <= tonumber(ARGV[4]) then
    return cjson.encode({ status = 'expired', expiresAt = tonumber(expiresAt) })
  end
end
if ARGV[2] ~= '' and tonumber(record.session.version) ~= tonumber(ARGV[2]) then
  return cjson.encode({
    status = 'conflict',
    actual = tonumber(record.session.version)
  })
end
if ARGV[5] ~= '' then
  local leaseRaw = redis.call('GET', KEYS[2])
  if not leaseRaw then
    return cjson.encode({ status = 'leaseLost' })
  end
  local lease = cjson.decode(leaseRaw)
  if lease.owner ~= ARGV[5] or tonumber(lease.until) <= tonumber(ARGV[4]) then
    return cjson.encode({ status = 'leaseLost' })
  end
end
local ttl = tonumber(ARGV[6])
redis.call('SET', KEYS[1], ARGV[3])
if ttl > 0 then
  redis.call('PEXPIRE', KEYS[1], ttl)
else
  redis.call('PERSIST', KEYS[1])
end
local oldMessage = ARGV[8]
local newMessage = ARGV[9]
if oldMessage ~= '' and oldMessage ~= newMessage then
  redis.call('DEL', ARGV[7] .. oldMessage)
end
if newMessage ~= '' then
  local messageKey = ARGV[7] .. newMessage
  redis.call('SET', messageKey, record.session.id)
  if ttl > 0 then
    redis.call('PEXPIRE', messageKey, ttl)
  end
end
return cjson.encode({ status = 'ok' })
`;

/** Acquire a lease unless another owner holds an unexpired one. */
export const acquireScript = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return cjson.encode({ status = 'missing' })
end
local record = cjson.decode(raw)
if record.session.status == 'closed' then
  return cjson.encode({ status = 'closed' })
end
local expiresAt = record.session.expiresAt
if expiresAt and tonumber(expiresAt) <= tonumber(ARGV[3]) then
  return cjson.encode({ status = 'expired', expiresAt = tonumber(expiresAt) })
end
local leaseRaw = redis.call('GET', KEYS[2])
if leaseRaw then
  local lease = cjson.decode(leaseRaw)
  if lease.owner ~= ARGV[1] and tonumber(lease.until) > tonumber(ARGV[3]) then
    return cjson.encode({ status = 'held' })
  end
end
local ttl = tonumber(ARGV[2])
local until = tonumber(ARGV[3]) + ttl
redis.call('SET', KEYS[2], cjson.encode({ owner = ARGV[1], until = until }))
if ttl > 0 then
  redis.call('PEXPIRE', KEYS[2], ttl)
end
return cjson.encode({ status = 'ok' })
`;

/** Extend only an unexpired lease still held by the caller. */
export const renewScript = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return cjson.encode({ status = 'missing' })
end
local record = cjson.decode(raw)
if record.session.status == 'closed' then
  return cjson.encode({ status = 'closed' })
end
local expiresAt = record.session.expiresAt
if expiresAt and tonumber(expiresAt) <= tonumber(ARGV[3]) then
  return cjson.encode({ status = 'expired', expiresAt = tonumber(expiresAt) })
end
local leaseRaw = redis.call('GET', KEYS[2])
if not leaseRaw then
  return cjson.encode({ status = 'lost' })
end
local lease = cjson.decode(leaseRaw)
if lease.owner ~= ARGV[1] or tonumber(lease.until) <= tonumber(ARGV[3]) then
  return cjson.encode({ status = 'lost' })
end
local ttl = tonumber(ARGV[2])
local until = tonumber(ARGV[3]) + ttl
redis.call('SET', KEYS[2], cjson.encode({ owner = ARGV[1], until = until }))
if ttl > 0 then
  redis.call('PEXPIRE', KEYS[2], ttl)
end
return cjson.encode({ status = 'ok' })
`;

/** Release a lease only when the caller still owns it. */
export const releaseScript = `
local leaseRaw = redis.call('GET', KEYS[1])
if leaseRaw then
  local lease = cjson.decode(leaseRaw)
  if lease.owner == ARGV[1] then
    redis.call('DEL', KEYS[1])
  end
end
return cjson.encode({ status = 'ok' })
`;

/** One bounded page of resumable sessions, ordered by session id. */
export const listActiveScript = `
local limit = tonumber(ARGV[2])
local start = '-'
if ARGV[1] ~= '' then
  start = '(' .. ARGV[1]
end
local ids = redis.call(
  'ZRANGEBYLEX', KEYS[1], start, '+', 'LIMIT', 0, limit
)
local sessions = {}
for i = 1, #ids do
  local id = ids[i]
  local raw = redis.call('GET', ARGV[4] .. id)
  if raw then
    local record = cjson.decode(raw)
    local expiresAt = record.session.expiresAt
    if record.session.status ~= 'closed'
      and (not expiresAt or tonumber(expiresAt) > tonumber(ARGV[3])) then
      sessions[#sessions + 1] = raw
    end
  else
    redis.call('ZREM', KEYS[1], id)
  end
end
local sessionsJson = '[]'
if #sessions > 0 then
  sessionsJson = cjson.encode(sessions)
end
local cursor = ''
if #ids == limit then
  cursor = ids[#ids]
end
return cjson.encode({ sessions = sessionsJson, cursor = cursor })
`;

/** One bounded page of closed or expired records, with index cleanup. */
export const sweepScript = `
local limit = tonumber(ARGV[2])
local start = '-'
if ARGV[1] ~= '' then
  start = '(' .. ARGV[1]
end
local ids = redis.call(
  'ZRANGEBYLEX', KEYS[1], start, '+', 'LIMIT', 0, limit
)
local removed = 0
for i = 1, #ids do
  local id = ids[i]
  local raw = redis.call('GET', ARGV[4] .. id)
  if raw then
    local record = cjson.decode(raw)
    local expiresAt = record.session.expiresAt
    local expired = expiresAt and tonumber(expiresAt) <= tonumber(ARGV[3])
    if record.session.status == 'closed' or expired then
      local message = record.session.message
      if message and message.id then
        redis.call('DEL', ARGV[5] .. message.id)
      end
      redis.call('DEL', ARGV[6] .. id)
      redis.call('DEL', ARGV[4] .. id)
      redis.call('ZREM', KEYS[1], id)
      removed = removed + 1
    end
  else
    redis.call('ZREM', KEYS[1], id)
  end
end
local cursor = ''
if #ids == limit then
  cursor = ids[#ids]
end
return cjson.encode({ removed = removed, cursor = cursor })
`;
