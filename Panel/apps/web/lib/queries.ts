import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api/client";
import { removeChatMessage, upsertChatMessage } from "@/lib/chat-cache";
import type { ChatMessage, LicenseConfiguration, Permission, ServerLog, TicketStatus } from "@/lib/types";
import { useLiveChannelConnected, type NativeWatchEntry } from "@/lib/use-live-channel";

export function useLicenses(search?: string) {
  return useQuery({ queryKey: ["licenses", search ?? ""], queryFn: () => api.getLicenses(search) });
}

export function useLicense(id: string) {
  return useQuery({ queryKey: ["license", id], queryFn: () => api.getLicense(id) });
}

export function useUpdateLicenseSettings(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: { serverName?: string; serverIp?: string; appealDiscordUrl?: string; gameplayProofEnabled?: boolean }) =>
      api.updateLicenseSettings(id, settings),
    onSuccess: (license) => {
      queryClient.setQueryData(["license", id], license);
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
    },
  });
}

export function useServerInfo(licenseId: string) {
  return useQuery({
    queryKey: ["server-info", licenseId],
    queryFn: () => api.getServerInfo(licenseId),
    // Polls even while the live channel is connected: the socket carries bans, logs and the live
    // roster, but never server info, so online status, player count and version would otherwise
    // stay as of page load. It is a single-row lookup, the same cadence as useServerInfos.
    refetchInterval: 30_000,
  });
}

export function useServerInfos() {
  return useQuery({
    queryKey: ["server-info-list"],
    queryFn: api.getServerInfos,
    refetchInterval: 30_000,
  });
}

export function useLicenseCounts(licenseId: string) {
  return useQuery({ queryKey: ["license-counts", licenseId], queryFn: () => api.getLicenseCounts(licenseId) });
}

export function useServerMetrics(licenseId: string) {
  return useQuery({ queryKey: ["server-metrics", licenseId], queryFn: () => api.getServerMetrics(licenseId) });
}

export function useServerAuditEvents(licenseId: string) {
  return useQuery({
    queryKey: ["server-audit-events", licenseId],
    queryFn: () => api.getServerAuditEvents(licenseId),
  });
}

export function useServerHealth(licenseId: string) {
  return useQuery({ queryKey: ["server-health", licenseId], queryFn: () => api.getServerHealth(licenseId) });
}

export function useGlobalStats() {
  return useQuery({ queryKey: ["global-stats"], queryFn: api.getGlobalStats, refetchInterval: 30_000 });
}

export function useAdminBanStats() {
  return useQuery({ queryKey: ["admin-ban-stats"], queryFn: api.getAdminBanStats, refetchInterval: 30_000 });
}

export function useConfiguration(licenseId: string) {
  return useQuery({ queryKey: ["configuration", licenseId], queryFn: () => api.getConfiguration(licenseId) });
}

export function useUpdateConfiguration(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (configuration: LicenseConfiguration) => api.updateConfiguration(licenseId, configuration),
    onSuccess: (configuration) => {
      queryClient.setQueryData(["configuration", licenseId], configuration);
    },
  });
}

export function useLicenseSettings(licenseId: string) {
  return useQuery({ queryKey: ["license-settings", licenseId], queryFn: () => api.getLicenseSettings(licenseId) });
}

export function useUpdateLicenseSettingsFields(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: import("@/lib/types").LicenseSettings) => api.updateServerConfigurationSettings(licenseId, settings),
    onSuccess: (settings) => queryClient.setQueryData(["license-settings", licenseId], settings),
  });
}

export function useUpdatePolicy(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (policy: {
      configuration: LicenseConfiguration;
      settings: import("@/lib/types").LicenseSettings;
    }) => api.updatePolicy(licenseId, policy),
    onSuccess: (policy) => {
      queryClient.setQueryData(["configuration", licenseId], policy.configuration);
      queryClient.setQueryData(["license-settings", licenseId], policy.settings);
    },
  });
}

export function usePlayers(licenseId: string, search?: string) {
  return useQuery({
    queryKey: ["players", licenseId, search ?? ""],
    queryFn: () => api.getPlayers(licenseId, search),
  });
}

export function usePlayer(id: string) {
  return useQuery({ queryKey: ["player", id], queryFn: () => api.getPlayer(id) });
}

export function useLivePlayers(licenseId: string) {
  const liveChannelConnected = useLiveChannelConnected(licenseId);
  return useQuery({
    queryKey: ["live-players", licenseId],
    queryFn: () => api.getLivePlayers(licenseId),
    // Fallback poll for the brief window before the WS connects (or if it drops) — the
    // players:live WS push (see use-live-channel.ts) is the primary, faster update path.
    refetchInterval: liveChannelConnected ? false : 15_000,
  });
}

export function useLivePlayerStats(
  licenseId: string,
  target: {
    serverId: number;
    playerLicense: string;
    connectionEpoch: number;
    resourceBootId: string;
  },
  enabled: boolean
) {
  return useQuery({
    queryKey: [
      "live-player-stats",
      licenseId,
      target.serverId,
      target.playerLicense,
      target.connectionEpoch,
      target.resourceBootId,
    ],
    queryFn: () => api.getLivePlayerStats({ licenseId, ...target }),
    enabled,
    staleTime: 30_000,
  });
}

export function useBanLivePlayer(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      serverId: number;
      playerLicense: string;
      connectionEpoch: number;
      resourceBootId: string;
      reason: string;
    }) =>
      api.banLivePlayer({ licenseId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bans", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["license-counts", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["live-players", licenseId] });
    },
  });
}

export function useKickLivePlayer(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      serverId: number;
      playerLicense: string;
      connectionEpoch: number;
      resourceBootId: string;
    }) => api.kickLivePlayer({ licenseId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["live-players", licenseId] });
    },
  });
}

export function useSendLivePlayerMessage(licenseId: string) {
  return useMutation({
    mutationFn: (input: {
      serverId: number;
      playerLicense: string;
      connectionEpoch: number;
      resourceBootId: string;
      message: string;
    }) => api.sendLivePlayerMessage({ licenseId, ...input }),
  });
}

// Wails-staff-only diagnostic toggle (native value watcher) — see api.toggleNativeWatch. No
// success toast: the UI reacts by visibly starting/stopping the live feed, a toast would be
// redundant. Errors do need one since the toggle button gives no other feedback on failure.
export function useToggleNativeWatch(licenseId: string) {
  return useMutation({
    mutationFn: (input: {
      serverId: number;
      playerLicense: string;
      connectionEpoch: number;
      resourceBootId: string;
      enabled: boolean;
    }) =>
      api.toggleNativeWatch({ licenseId, ...input }),
    onError: () => toast.error("Could not toggle native watcher"),
  });
}

// Rolling feed for a single watched player, filled entirely by useLiveChannel's setQueryData on
// `player:nativeWatch` — there's no REST endpoint for this (realtime-push-only diagnostic
// telemetry, nothing persisted), so queryFn is just a placeholder for the "nothing received yet"
// state. staleTime: Infinity means it never refetches over that placeholder once real entries
// have landed in the cache; disabled entirely while no serverId is being watched.
export function useNativeWatchFeed(licenseId: string, serverId: number | null) {
  return useQuery({
    queryKey: ["native-watch", licenseId, serverId ?? -1],
    queryFn: (): NativeWatchEntry[] => [],
    enabled: serverId !== null,
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

export function useBans(licenseId: string) {
  return useQuery({ queryKey: ["bans", licenseId], queryFn: () => api.getBans(licenseId) });
}

export function useCreateBan(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { playerId: string; reason: string }) =>
      api.createBan({ licenseId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bans", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["license-counts", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["players", licenseId] });
    },
  });
}

export function useDeleteBan(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (banId: string) => api.deleteBan(banId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bans", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["license-counts", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["players", licenseId] });
    },
  });
}

export function useLogs(licenseId: string, severity?: ServerLog["severity"]) {
  const liveChannelConnected = useLiveChannelConnected(licenseId);
  return useQuery({
    queryKey: ["logs", licenseId, severity ?? "all"],
    queryFn: () => api.getLogs(licenseId, severity),
    refetchInterval: liveChannelConnected ? false : 30_000,
  });
}

export function useServerDevLogs(licenseId: string, scope: "SERVER" | "PLAYER") {
  return useQuery({ queryKey: ["server-devlogs", licenseId, scope], queryFn: () => api.getServerDevLogs(licenseId, scope) });
}

export function useExecuteConsoleCommand(licenseId: string) {
  return useMutation({
    mutationFn: (command: string) => api.executeConsoleCommand(licenseId, command),
  });
}

export function useMembers(licenseId: string) {
  return useQuery({ queryKey: ["members", licenseId], queryFn: () => api.getMembers(licenseId) });
}

export function useRemoveMember(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) => api.removeMember(memberId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["members", licenseId] }),
  });
}

export function useLookupDiscordUser(licenseId: string, discordQuery: string) {
  return useQuery({
    queryKey: ["discord-lookup", licenseId, discordQuery],
    queryFn: () => api.lookupDiscordUser(licenseId, discordQuery),
    enabled: Boolean(licenseId) && Boolean(discordQuery),
    retry: false,
  });
}

export function useAddMember(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { discordId: string; displayName: string; permissions: Permission[] }) => api.addMember(licenseId, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["members", licenseId] }),
  });
}

export function useUpdateMemberPermissions(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ memberId, permissions }: { memberId: string; permissions: Permission[] }) =>
      api.updateMemberPermissions(memberId, permissions),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["members", licenseId] }),
  });
}

export function useTickets() {
  return useQuery({ queryKey: ["tickets"], queryFn: api.getTickets });
}

export function useCreateTicket() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string; content: string }) => api.createTicket(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tickets"] }),
  });
}

export function useTicket(id: string) {
  return useQuery({ queryKey: ["ticket", id], queryFn: () => api.getTicket(id) });
}

export function useReplyToTicket(ticketId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (content: string) => api.replyToTicket(ticketId, content),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ticket", ticketId] });
      queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
  });
}

export function useUpdateTicketStatus(ticketId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (status: TicketStatus) => api.updateTicketStatus(ticketId, status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ticket", ticketId] });
      queryClient.invalidateQueries({ queryKey: ["tickets"] });
    },
  });
}

export function useDeleteTicket() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ticketId: string) => api.deleteTicket(ticketId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tickets"] });
      queryClient.invalidateQueries({ queryKey: ["ticket-transcripts"] });
    },
  });
}

export function useTicketTranscripts() {
  return useQuery({ queryKey: ["ticket-transcripts"], queryFn: api.getTicketTranscripts });
}

export function useTicketTranscript(id: string) {
  return useQuery({ queryKey: ["ticket-transcript", id], queryFn: () => api.getTicketTranscript(id) });
}

export function useChatMessages() {
  return useQuery({ queryKey: ["chat-messages"], queryFn: api.getChatMessages, refetchInterval: 15_000 });
}

export function useSendChatMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (content: string) => api.sendChatMessage(content),
    onSuccess: (message) => {
      queryClient.setQueryData<ChatMessage[]>(["chat-messages"], (messages) =>
        upsertChatMessage(messages, message)
      );
      queryClient.invalidateQueries({ queryKey: ["chat-messages"] });
    },
  });
}

export function useDeleteChatMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteChatMessage(id),
    onSuccess: (_result, id) => {
      queryClient.setQueryData<ChatMessage[]>(["chat-messages"], (messages) =>
        removeChatMessage(messages, id)
      );
      queryClient.invalidateQueries({ queryKey: ["chat-messages"] });
    },
  });
}

export function useMuteChatUser() {
  return useMutation({
    mutationFn: ({ userId, minutes }: { userId: string; minutes: number }) => api.muteChatUser(userId, minutes),
  });
}

export function useApiKeys() {
  return useQuery({ queryKey: ["api-keys"], queryFn: api.getApiKeys });
}

export function useCreateApiKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ name, licenseId }: { name: string; licenseId: string }) => api.createApiKey(name, licenseId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["api-keys"] }),
  });
}

export function useRevokeApiKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.revokeApiKey(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["api-keys"] }),
  });
}

export function useVersions() {
  return useQuery({ queryKey: ["versions"], queryFn: api.getVersions });
}

export function useAdminVersions() {
  return useQuery({ queryKey: ["admin-versions"], queryFn: api.getAdminVersions });
}

export function useRollbackVersion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.rollbackVersion,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["versions"] });
      queryClient.invalidateQueries({ queryKey: ["admin-versions"] });
    },
  });
}

export function useDeleteVersion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.deleteVersion,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["versions"] });
      queryClient.invalidateQueries({ queryKey: ["admin-versions"] });
    },
  });
}

export function useCreateVersion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { version: string; changelog: string }) => api.createVersion(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["versions"] });
      queryClient.invalidateQueries({ queryKey: ["admin-versions"] });
    },
  });
}

export function useReleaseFiles(version: string, enabled: boolean) {
  return useQuery({
    queryKey: ["release-files", version],
    queryFn: () => api.getReleaseFiles(version),
    enabled,
  });
}

export function useUploadReleaseFiles(version: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { files: Array<{ file: File; path: string }>; replaceAll: boolean }) =>
      api.uploadReleaseFiles({ version, ...input }),
    onSuccess: (files) => {
      queryClient.setQueryData(["release-files", version], files);
      queryClient.invalidateQueries({ queryKey: ["versions"] });
      queryClient.invalidateQueries({ queryKey: ["admin-versions"] });
    },
  });
}

export function useDeleteReleaseFiles(version: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (paths: string[]) => api.deleteReleaseFiles(version, paths),
    onSuccess: (files) => {
      queryClient.setQueryData(["release-files", version], files);
      queryClient.invalidateQueries({ queryKey: ["versions"] });
      queryClient.invalidateQueries({ queryKey: ["admin-versions"] });
    },
  });
}

export function usePushHotfix() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (files: Array<{ file: File; path: string }>) => api.pushHotfix({ files }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["versions"] });
      queryClient.invalidateQueries({ queryKey: ["admin-versions"] });
    },
  });
}

export function usePlans() {
  return useQuery({ queryKey: ["payment-plans"], queryFn: api.getPlans });
}

export function useCreateCheckout() {
  return useMutation({
    mutationFn: ({ planId, currencyId, apiKeyId, couponCode }: { planId: string; currencyId: string; apiKeyId?: string; couponCode?: string }) =>
      api.createCheckout(planId, currencyId, apiKeyId, couponCode),
  });
}

export function usePaymentStatus(orderId: string | null) {
  return useQuery({
    queryKey: ["payment-status", orderId],
    queryFn: () => api.getPaymentStatus(orderId!),
    enabled: Boolean(orderId),
    refetchInterval: (query) => (query.state.data?.status === "pending" ? 5000 : false),
  });
}

export function useCoupons() {
  return useQuery({ queryKey: ["coupons"], queryFn: api.getCoupons });
}

export function useToggleCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.toggleCoupon(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["coupons"] }),
  });
}

export function useCreateCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof api.createCoupon>[0]) => api.createCoupon(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["coupons"] }),
  });
}

export function useDeleteCoupon() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteCoupon(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["coupons"] }),
  });
}

export function useUsers() {
  return useQuery({ queryKey: ["users"], queryFn: api.getUsers });
}

export function useToggleUserBan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.toggleUserBan(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["users"] }),
  });
}

export function useToggleUserAdmin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.toggleUserAdmin(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["users"] }),
  });
}

export function useDeleteUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteUser(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["users"] }),
  });
}

export function useToggleLicenseBan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, banReason }: { id: string; banReason?: string }) => api.toggleLicenseBan(id, banReason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
      queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
    },
  });
}

export function useAdminLicenses() {
  return useQuery({ queryKey: ["admin-licenses"], queryFn: api.getAdminLicenses });
}

export function useTemporaryServerAccess(id: string) {
  return useQuery({
    queryKey: ["temporary-server-access", id],
    queryFn: () => api.getTemporaryServerAccess(id),
    refetchInterval: 15_000,
  });
}

function invalidateServerAccessQueries(queryClient: ReturnType<typeof useQueryClient>, id: string) {
  queryClient.invalidateQueries({ queryKey: ["licenses"] });
  queryClient.invalidateQueries({ queryKey: ["server-info-list"] });
  queryClient.invalidateQueries({ queryKey: ["global-stats"] });
  queryClient.invalidateQueries({ queryKey: ["license", id] });
  queryClient.invalidateQueries({ queryKey: ["server-info", id] });
}

export function useGrantTemporaryServerAccess(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (minutes: api.TemporaryServerAccessMinutes) => api.grantTemporaryServerAccess(id, minutes),
    onSuccess: (status) => {
      queryClient.setQueryData(["temporary-server-access", id], status);
      invalidateServerAccessQueries(queryClient, id);
    },
  });
}

export function useRevokeTemporaryServerAccess(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.revokeTemporaryServerAccess(id),
    onSuccess: () => {
      queryClient.setQueryData<api.TemporaryServerAccessStatus>(["temporary-server-access", id], (current) => current ? {
        ...current,
        hasDashboardAccess: current.hasPermanentAccess,
        temporaryAccessExpiresAt: null,
      } : current);
      invalidateServerAccessQueries(queryClient, id);
    },
  });
}

export function useDeleteLicense() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteLicense(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
      queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
    },
  });
}

export function useResetLicenseIp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.resetLicenseIp(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
      queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
    },
  });
}

export function useModifyLicenseDuration() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, unit }: { id: string; action: "add" | "remove"; unit: api.DurationUnit }) =>
      api.modifyLicenseDuration(id, action, unit),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
      queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
    },
  });
}

export function useRedemptionKeys(search: string) {
  return useQuery({
    queryKey: ["redemption-keys", search],
    queryFn: () => api.getRedemptionKeys(search),
  });
}

export function useDevLogs(params: { page: number; licenseId?: string }) {
  return useQuery({
    queryKey: ["devlogs", params.page, params.licenseId ?? null],
    queryFn: () => api.getDevLogs(params),
  });
}

export function useSystemMetrics() {
  return useQuery({ queryKey: ["system-metrics"], queryFn: api.getSystemMetrics, refetchInterval: 10_000 });
}

export function useServerHealthOverview() {
  return useQuery({ queryKey: ["server-health-overview"], queryFn: api.getServerHealthOverview, refetchInterval: 30_000 });
}

export function useCreateRedemptionKeys() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { duration: api.RedemptionKeyDuration; count: number }) =>
      api.createRedemptionKeys(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["redemption-keys"] }),
  });
}

export function useDeleteRedemptionKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteRedemptionKey(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["redemption-keys"] }),
  });
}

export function useRedeemCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api.redeemCode(code),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
      queryClient.invalidateQueries({ queryKey: ["redemption-keys"] });
    },
  });
}
