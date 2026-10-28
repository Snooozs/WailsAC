import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import * as api from "@/lib/api/client";
import type {
  AdminCustomerFilter,
  EmailPreferencesUpdate,
  GlobeSnapshot,
  LicenseConfiguration,
  MailFolder,
  Permission,
  ServerLog,
} from "@/lib/types";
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

export const PLAYER_SUGGESTION_MIN_CHARS = 2;
export const PLAYER_SUGGESTION_LIMIT = 8;

/** Autocomplete for the lookup field: the same search the lookup runs, capped to a handful of rows
 *  and only once a few characters are typed. The previous list stays visible while the next one loads. */
export function usePlayerSuggestions(licenseId: string, term: string) {
  return useQuery({
    queryKey: ["player-suggestions", licenseId, term],
    queryFn: () => api.getPlayers(licenseId, term, PLAYER_SUGGESTION_LIMIT),
    enabled: term.length >= PLAYER_SUGGESTION_MIN_CHARS,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

/** Which connections have a fresh screenshot, kept current by the `player:screenshot` event. */
export function useScreenshotStamps(licenseId: string, enabled = true) {
  return useQuery({
    queryKey: ["screenshots", licenseId],
    queryFn: () => api.getScreenshotStamps(licenseId),
    enabled,
    staleTime: 5_000,
    refetchInterval: 30_000,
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

/**
 * The Globe's players and saved country list. Polled while the tab is visible; joins and leaves on the
 * live channel invalidate it at once (see use-live-channel.ts), so the poll only has to cover the
 * moment a location or a VPN answer arrives a little after the join.
 */
export function useGlobe(licenseId: string) {
  return useQuery({
    queryKey: ["globe", licenseId],
    queryFn: () => api.getGlobe(licenseId),
    refetchInterval: 4_000,
    refetchIntervalInBackground: false,
  });
}

export function useGlobeStats(licenseId: string) {
  return useQuery({
    queryKey: ["globe-stats", licenseId],
    queryFn: () => api.getGlobeStats(licenseId),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

export function useSaveAllowedCountries(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (countries: string[]) => api.saveAllowedCountries(licenseId, countries),
    onSuccess: ({ allowedCountries }) => {
      queryClient.setQueryData<GlobeSnapshot>(["globe", licenseId], (previous) =>
        previous ? { ...previous, allowedCountries } : previous
      );
      queryClient.invalidateQueries({ queryKey: ["globe", licenseId] });
      queryClient.invalidateQueries({ queryKey: ["license-settings", licenseId] });
    },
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

export function useSavePlayerNote(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      serverId: number;
      playerLicense: string;
      connectionEpoch: number;
      resourceBootId: string;
      text: string;
    }) => api.savePlayerNote({ licenseId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["live-player-stats", licenseId] });
    },
  });
}

export function useDeletePlayerNote(licenseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      serverId: number;
      playerLicense: string;
      connectionEpoch: number;
      resourceBootId: string;
    }) => api.deletePlayerNote({ licenseId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["live-player-stats", licenseId] });
    },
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

export function useAdminCustomers(params: { q: string; filter: AdminCustomerFilter }) {
  return useQuery({
    queryKey: ["admin-customers", params.q, params.filter],
    queryFn: () => api.getAdminCustomers(params),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  });
}

export function useAdminCustomer(id: string | null) {
  const queryClient = useQueryClient();
  const queryKey = ["admin-customer", id];
  return useQuery({
    queryKey,
    // A reload of a profile that is already cached is not a second look, so the server skips its access log.
    queryFn: () => api.getAdminCustomer(id!, { refresh: queryClient.getQueryData(queryKey) !== undefined }),
    enabled: id !== null,
    refetchOnWindowFocus: false,
  });
}

/** Every account or server action changes what the Find customer list and profile show. */
function invalidateCustomerQueries(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ["admin-customers"] });
  queryClient.invalidateQueries({ queryKey: ["admin-customer"] });
}

export function useToggleUserBan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.toggleUserBan(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
      invalidateCustomerQueries(queryClient);
    },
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
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: ["users"] });
      queryClient.removeQueries({ queryKey: ["admin-customer", id] });
      invalidateCustomerQueries(queryClient);
    },
  });
}

export function useToggleLicenseBan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, banReason }: { id: string; banReason?: string }) => api.toggleLicenseBan(id, banReason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["licenses"] });
      queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
      invalidateCustomerQueries(queryClient);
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
      invalidateCustomerQueries(queryClient);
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
      invalidateCustomerQueries(queryClient);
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
      invalidateCustomerQueries(queryClient);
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

// ---------------------------------------------------------------------------
// Mail (admin)
// ---------------------------------------------------------------------------

const MAIL_POLL_MS = 30_000;

function invalidateMailQueries(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ predicate: (query) => typeof query.queryKey[0] === "string" && query.queryKey[0].startsWith("mail-") });
}

export function useMailOverview() {
  return useQuery({ queryKey: ["mail-overview"], queryFn: api.getMailOverview, refetchInterval: MAIL_POLL_MS });
}

export function useMailList(folder: MailFolder, q: string) {
  return useInfiniteQuery({
    queryKey: ["mail-list", folder, q],
    queryFn: ({ pageParam }) => api.getMailList({ folder, q, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    placeholderData: keepPreviousData,
    refetchInterval: MAIL_POLL_MS,
  });
}

export function useMailThread(id: string | null) {
  const queryClient = useQueryClient();
  const queryKey = ["mail-thread", id];
  return useQuery({
    queryKey,
    // A reload of a message that is already open is not a second look, so the server skips its access log.
    queryFn: () => api.getMailThread(id!, { refresh: queryClient.getQueryData(queryKey) !== undefined }),
    enabled: id !== null,
    refetchOnWindowFocus: false,
  });
}

export function useSendMail() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: api.sendMail, onSuccess: () => invalidateMailQueries(queryClient) });
}

export function useUpdateMail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: { read?: boolean; archived?: boolean; spam?: boolean } }) => api.updateMail(id, changes),
    onSuccess: () => invalidateMailQueries(queryClient),
  });
}

export function useDeleteMail() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: api.deleteMail, onSuccess: () => invalidateMailQueries(queryClient) });
}

export function useRetryMail() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: api.retryMail, onSuccess: () => invalidateMailQueries(queryClient) });
}

export function useSyncMail() {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: api.syncMail, onSuccess: () => invalidateMailQueries(queryClient) });
}

export function useMailRecipients(q: string) {
  return useQuery({
    queryKey: ["mail-recipients", q],
    queryFn: () => api.getMailRecipients(q),
    enabled: q.trim().length >= 2,
    staleTime: 30_000,
  });
}

// ---------------------------------------------------------------------------
// Email preferences (own account)
// ---------------------------------------------------------------------------

export function useEmailPreferences() {
  return useQuery({ queryKey: ["email-preferences"], queryFn: api.getEmailPreferences });
}

export function useUpdateEmailPreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: EmailPreferencesUpdate) => api.updateEmailPreferences(changes),
    onSuccess: (preferences) => queryClient.setQueryData(["email-preferences"], preferences),
  });
}
