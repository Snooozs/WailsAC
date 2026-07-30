const { PermissionFlagsBits } = require("discord.js");

function hasOneRole(member, roleIds) {
  return roleIds.some((roleId) => member.roles.cache.has(roleId));
}

function isDiscordAdministrator(member) {
  return member.permissions.has(PermissionFlagsBits.Administrator);
}

function isStaff(member, config) {
  return (
    isDiscordAdministrator(member) ||
    hasOneRole(member, config.discord.adminRoleIds) ||
    hasOneRole(member, config.discord.supportRoleIds)
  );
}

function isBotOwner(user, member, config) {
  return user.id === config.discord.ownerId || isDiscordAdministrator(member);
}

module.exports = { isBotOwner, isStaff };
