# Panel scan

Generated from 128 TSX files under `apps/web/app` and `apps/web/components` by `ideas/idea_008_panel-scanner`. Do not edit by hand; regenerate.
Parsed with the TypeScript compiler 6.0.2.

Query hooks found: 40; mutation hooks: 39.

| rule | findings | files |
|---|---|---|
| Q1 | 57 | 27 |
| T1 | 6 | 4 |
| A1 | 10 | 8 |
| A2 | 18 | 7 |
| A3 | 2 | 2 |

## Q1 Query result shown without an error state (57)

The component reads a query hook and never looks at `isError`/`error`/`status`, and the app has no global query error handler, so after the retries a failed request leaves `data` undefined and the page shows its empty or zero state.

| file | line | code |
|---|---|---|
| app/dashboard/admin/coupons/page.tsx | 136 | `{ data: coupons, isLoading } = useCoupons()` |
| app/dashboard/admin/page.tsx | 21 | `{ data: metrics } = useSystemMetrics()` |
| app/dashboard/admin/page.tsx | 97 | `{ data: stats, isLoading: statsLoading } = useGlobalStats()` |
| app/dashboard/admin/page.tsx | 98 | `{ data: banStats, isLoading: banStatsLoading } = useAdminBanStats()` |
| app/dashboard/admin/page.tsx | 99 | `{ data: licenses, isLoading: licensesLoading } = useLicenses()` |
| app/dashboard/admin/page.tsx | 100 | `{ data: users, isLoading: usersLoading } = useUsers()` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 44 | `{ data: health, isLoading } = useServerHealth(serverId)` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 88 | `{ data: license, isLoading: licenseLoading } = useLicense(serverId)` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 89 | `{ data: info, isLoading: infoLoading } = useServerInfo(serverId)` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 138 | `{ data: logs, isLoading } = useLogs(serverId)` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 164 | `{ data: players, isLoading } = usePlayers(serverId)` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 165 | `{ data: counts } = useLicenseCounts(serverId)` |
| app/dashboard/admin/servers/[serverId]/page.tsx | 166 | `{ data: auditEvents, isLoading: auditLoading } = useServerAuditEvents(serverId)` |
| app/dashboard/admin/servers/page.tsx | 250 | `{ data: licenses, isLoading } = useAdminLicenses()` |
| app/dashboard/admin/users/page.tsx | 36 | `{ data: users, isLoading } = useUsers()` |
| app/dashboard/admin/versions/page.tsx | 308 | `stored = useReleaseFiles(version.version, open)` |
| app/dashboard/admin/versions/page.tsx | 487 | `{ data: versions, isLoading } = useAdminVersions()` |
| app/dashboard/download/page.tsx | 16 | `{ data: versions, isLoading } = useVersions()` |
| app/dashboard/page.tsx | 50 | `{ data: stats, isLoading: statsLoading } = useGlobalStats()` |
| app/dashboard/page.tsx | 51 | `{ data: licenses, isLoading: licensesLoading } = useLicenses()` |
| app/dashboard/page.tsx | 52 | `{ data: serverInfos, isLoading: serverInfosLoading } = useServerInfos()` |
| app/dashboard/server/[serverId]/admins/page.tsx | 253 | `{ data: members, isLoading } = useMembers(params.serverId)` |
| app/dashboard/server/[serverId]/bans/page.tsx | 199 | `{ data: bans, isLoading } = useBans(params.serverId)` |
| app/dashboard/server/[serverId]/bypass/page.tsx | 17 | `{ data: settings, isLoading } = useLicenseSettings(params.serverId)` |
| app/dashboard/server/[serverId]/bypass/page.tsx | 18 | `{ data: license } = useLicense(params.serverId)` |
| app/dashboard/server/[serverId]/configuration/page.tsx | 916 | `{ data: configuration, isLoading: configurationLoading } = useConfiguration(params.serverI` |
| app/dashboard/server/[serverId]/configuration/page.tsx | 917 | `{ data: license, isLoading: licenseLoading } = useLicense(params.serverId)` |
| app/dashboard/server/[serverId]/configuration/page.tsx | 918 | `{ data: settings, isLoading: settingsLoading } = useLicenseSettings(params.serverId)` |
| app/dashboard/server/[serverId]/console/page.tsx | 24 | `{ data: logs, isLoading } = useLogs(params.serverId)` |
| app/dashboard/server/[serverId]/layout.tsx | 13 | `{ data: license, isLoading: licenseLoading } = useLicense(params.serverId)` |
| app/dashboard/server/[serverId]/layout.tsx | 14 | `{ data: info, isLoading: infoLoading } = useServerInfo(params.serverId)` |
| app/dashboard/server/[serverId]/logs/page.tsx | 26 | `{ data: logs, isLoading } = useLogs(params.serverId, tab === "all" ? undefined : tab)` |
| app/dashboard/server/[serverId]/lookup/page.tsx | 17 | `{ data: players, isLoading } = usePlayers(params.serverId, target?.term ?? "")` |
| app/dashboard/server/[serverId]/map/page.tsx | 22 | `{ data: livePlayers } = useLivePlayers(params.serverId)` |
| app/dashboard/server/[serverId]/multistream/page.tsx | 66 | `{ data: players, isLoading } = useLivePlayers(params.serverId)` |
| app/dashboard/server/[serverId]/page.tsx | 35 | `{ data: license, isLoading } = useLicense(licenseId)` |
| app/dashboard/server/[serverId]/page.tsx | 107 | `{ data: license, isLoading } = useLicense(licenseId)` |
| app/dashboard/server/[serverId]/page.tsx | 163 | `{ data: health, isLoading } = useServerHealth(licenseId)` |
| app/dashboard/server/[serverId]/page.tsx | 220 | `{ data: info, isLoading: infoLoading } = useServerInfo(params.serverId)` |
| app/dashboard/server/[serverId]/page.tsx | 221 | `{ data: metrics, isLoading: metricsLoading } = useServerMetrics(params.serverId)` |
| app/dashboard/server/[serverId]/page.tsx | 222 | `{ data: counts } = useLicenseCounts(params.serverId)` |
| app/dashboard/server/[serverId]/page.tsx | 223 | `{ data: logs } = useLogs(params.serverId)` |
| app/dashboard/server/[serverId]/players/page.tsx | 194 | `{ data: entries } = useNativeWatchFeed(licenseId, serverId)` |
| app/dashboard/server/[serverId]/players/page.tsx | 255 | `{ data: players, isLoading } = usePlayers(params.serverId, search)` |
| app/dashboard/server/[serverId]/players/page.tsx | 256 | `{ data: counts } = useLicenseCounts(params.serverId)` |
| app/dashboard/server/[serverId]/players/page.tsx | 261 | `{ data: livePlayers, isLoading: isLoadingLive } = useLivePlayers(params.serverId)` |
| app/dashboard/server/[serverId]/players/page.tsx | 268 | `{ data: serverInfo } = useServerInfo(params.serverId)` |
| app/dashboard/server/[serverId]/players/page.tsx | 272 | `{ data: screenshotStamps } = useScreenshotStamps(params.serverId, liveTabActive && screens` |
| app/dashboard/server/page.tsx | 45 | `{ data: licenses, isLoading } = useLicenses()` |
| app/dashboard/server/page.tsx | 46 | `{ data: serverInfos, isLoading: serverInfosLoading } = useServerInfos()` |
| components/app-sidebar.tsx | 87 | `{ data: licenses } = useLicenses()` |
| components/app-sidebar.tsx | 88 | `{ data: serverInfos } = useServerInfos()` |
| components/checkout-dialog.tsx | 34 | `{ data: plans } = usePlans()` |
| components/command-palette.tsx | 31 | `{ data: licenses } = useLicenses()` |
| components/globe/globe-view.tsx | 54 | `globe = useGlobe(licenseId)` |
| components/player-search-combobox.tsx | 55 | `{ data, isFetching } = usePlayerSuggestions(licenseId, debounced)` |
| components/redemption-key-manager.tsx | 124 | `{ data, isLoading } = useRedemptionKeys(search)` |

## T1 Success toast before the request has answered (6)

A `mutate`/`mutateAsync` call is followed in the same block by `toast.success(...)`; the toast fires before the server has answered, so a failed request still says it worked.

| file | line | code |
|---|---|---|
| app/dashboard/admin/coupons/page.tsx | 190 | `toast.success("Coupon deleted");` |
| app/dashboard/admin/users/page.tsx | 108 | `toast.success(user.isAdmin ? '${user.username} is no longer an admin' : '${user.username} ` |
| app/dashboard/admin/users/page.tsx | 116 | `toast.success(user.isBanned ? '${user.username} unsuspended' : '${user.username} suspended` |
| app/dashboard/server/[serverId]/admins/page.tsx | 295 | `toast.success('${member.displayName} removed');` |
| app/dashboard/server/[serverId]/bans/page.tsx | 180 | `toast.success('${ban.playerName} unbanned');` |
| app/dashboard/server/[serverId]/bans/page.tsx | 279 | `toast.success('${ban.playerName} unbanned');` |

## A1 Icon-only button without an accessible name (10)

A button whose only content is an icon, with no `aria-label`, `aria-labelledby` or `title` (on the button or on the trigger that renders it): a screen reader announces just "button". Base UI `render={<Button />}` triggers are followed.

| file | line | code |
|---|---|---|
| app/dashboard/admin/coupons/page.tsx | 177 | `<AlertDialogTrigger render={<Button size="icon-sm" variant="outline" className="text-destr` |
| app/dashboard/admin/servers/page.tsx | 139 | `<DropdownMenuTrigger render={<Button size="icon-sm" variant="outline" />}> <MoreHorizontal` |
| app/dashboard/admin/users/page.tsx | 93 | `<DropdownMenuTrigger render={ <Button size="icon-sm" variant="outline" disabled={user.id =` |
| app/dashboard/admin/versions/page.tsx | 554 | `<Button size="icon-sm" variant="outline" className="text-destructive" onClick={() => delet` |
| app/dashboard/models/page.tsx | 238 | `<Button variant="outline" size="icon-sm" disabled={page === 1} onClick={() => setPage((p) ` |
| app/dashboard/models/page.tsx | 249 | `<Button variant="outline" size="icon-sm" disabled={page === totalPages} onClick={() => set` |
| app/dashboard/server/[serverId]/admins/page.tsx | 212 | `<DialogTrigger render={<Button variant="ghost" size="icon-sm" />}> <Edit className="size-4` |
| app/dashboard/server/[serverId]/admins/page.tsx | 289 | `<Button variant="ghost" size="icon-sm" className="text-destructive" onClick={() => { remov` |
| app/dashboard/server/[serverId]/bans/page.tsx | 264 | `<AlertDialogTrigger render={<Button variant="ghost" size="icon-sm" className="text-destruc` |
| app/dashboard/server/[serverId]/players/page.tsx | 100 | `<DialogTrigger render={<Button variant="ghost" size="icon-sm" className="text-destructive"` |

## A2 Label that labels nothing (18)

A `<Label>` with no `htmlFor` that wraps no form control, or whose `htmlFor` names an id no element in the file has: clicking it focuses nothing and the control has no label.

| file | line | code |
|---|---|---|
| app/dashboard/account/page.tsx | 97 | `<Label>Password</Label>` |
| app/dashboard/account/page.tsx | 189 | `<Label>Password</Label>` |
| app/dashboard/account/page.tsx | 229 | `<Label>Username</Label>` |
| app/dashboard/account/page.tsx | 233 | `<Label>E-Mail</Label>` |
| app/dashboard/account/page.tsx | 246 | `<Label className="font-normal">2FA enabled</Label>` |
| app/dashboard/admin/coupons/page.tsx | 73 | `<Label>Code</Label>` |
| app/dashboard/admin/coupons/page.tsx | 77 | `<Label>Latest versions (optional)</Label>` |
| app/dashboard/admin/coupons/page.tsx | 82 | `<Label>Type</Label>` |
| app/dashboard/admin/coupons/page.tsx | 94 | `<Label>Discount</Label>` |
| app/dashboard/admin/coupons/page.tsx | 99 | `<Label>Maximum uses (optional)</Label>` |
| app/dashboard/admin/servers/page.tsx | 68 | `<Label>Reason</Label>` |
| app/dashboard/admin/versions/page.tsx | 139 | `<Label>Version</Label>` |
| app/dashboard/admin/versions/page.tsx | 147 | `<Label>Changelog</Label>` |
| app/dashboard/server/[serverId]/admins/page.tsx | 140 | `<Label>Discord ID or username</Label>` |
| app/dashboard/server/[serverId]/admins/page.tsx | 165 | `<Label>Permissions</Label>` |
| app/dashboard/server/[serverId]/players/page.tsx | 112 | `<Label>Reason</Label>` |
| components/redemption-key-manager.tsx | 78 | `<Label>Duration</Label>` |
| components/redemption-key-manager.tsx | 93 | `<Label>Quantity</Label>` |

## A3 Click handler on a non-interactive element without a keyboard path (2)

A `<tr>`/`<TableRow>`/`<div>` with an `onClick` and no way to reach (`tabIndex`) and activate (a key handler) it from the keyboard. Overlay clicks, stop-propagation wrappers and option/group roles are not reported.

| file | line | code |
|---|---|---|
| app/dashboard/admin/servers/page.tsx | 109 | `<TableRow className="cursor-pointer" onClick={() => router.push(detailUrl)}> <TableCell cl` |
| app/dashboard/server/[serverId]/bans/page.tsx | 237 | `<TableRow key={ban.id} className="cursor-pointer" onClick={() => setSelectedBan(ban)} > <T` |

