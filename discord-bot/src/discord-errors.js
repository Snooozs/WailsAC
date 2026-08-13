function discordErrorCode(error) {
  const direct = Number(error?.code);
  if (Number.isInteger(direct)) return direct;
  const nested = Number(error?.rawError?.code);
  return Number.isInteger(nested) ? nested : null;
}

function isStaleDiscordResourceError(error) {
  return [10003, 10008, 10015, 10062].includes(discordErrorCode(error));
}

module.exports = { discordErrorCode, isStaleDiscordResourceError };
