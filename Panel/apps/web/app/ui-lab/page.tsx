"use client";

import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  Ban,
  Bell,
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Command,
  Crosshair,
  Database,
  Hexagon,
  LayoutGrid,
  Menu,
  MoreHorizontal,
  Plus,
  Search,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  UserRound,
  Users,
  X,
} from "lucide-react";
import Image from "next/image";
import { useMemo, useState } from "react";

import styles from "./ui-lab.module.css";

type ConceptId = "command" | "nightwatch" | "signal";

const concepts: Array<{
  id: ConceptId;
  index: string;
  name: string;
  character: string;
  summary: string;
}> = [
  {
    id: "command",
    index: "01",
    name: "Command Center",
    character: "Focused · cinematic · premium",
    summary: "A security cockpit that puts incidents and server health before navigation.",
  },
  {
    id: "nightwatch",
    index: "02",
    name: "Nightwatch",
    character: "Editorial · calm · confident",
    summary: "A spacious control panel with strong hierarchy and almost no visual noise.",
  },
  {
    id: "signal",
    index: "03",
    name: "Signal Grid",
    character: "Dense · technical · operator-first",
    summary: "A fast data console for admins who want maximum information on one screen.",
  },
];

const incidents = [
  { player: "NOVA_X", detection: "Weapon injection", time: "12 sec", severity: "CRITICAL" },
  { player: "westside.44", detection: "Impossible movement", time: "48 sec", severity: "HIGH" },
  { player: "Marlo", detection: "Resource tampering", time: "2 min", severity: "HIGH" },
];

const servers = [
  { name: "Frankfurt Prime", region: "EU Central", players: 184, max: 256, status: "Protected" },
  { name: "Los Santos WL", region: "EU West", players: 91, max: 128, status: "Protected" },
  { name: "Dev Cluster", region: "Private", players: 12, max: 32, status: "Updating" },
];

function LogoMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={styles.logoMark}>
      <Image src="/brand/wails-logo.png" width={compact ? 26 : 32} height={compact ? 26 : 32} alt="Wails" priority />
    </span>
  );
}

function ConceptPicker({ active, onChange }: { active: ConceptId; onChange: (id: ConceptId) => void }) {
  const current = concepts.find((concept) => concept.id === active) ?? concepts[0];

  return (
    <header className={styles.labHeader}>
      <div className={styles.labBrand}>
        <LogoMark compact />
        <div>
          <strong>WAILS / UI LAB</strong>
          <span>Local concept preview</span>
        </div>
      </div>

      <div className={styles.conceptPicker} role="tablist" aria-label="Design concept">
        {concepts.map((concept) => (
          <button
            key={concept.id}
            type="button"
            role="tab"
            aria-selected={active === concept.id}
            className={active === concept.id ? styles.conceptButtonActive : styles.conceptButton}
            onClick={() => onChange(concept.id)}
          >
            <span>{concept.index}</span>
            {concept.name}
          </button>
        ))}
      </div>

      <div className={styles.labMeta}>
        <span className={styles.prototypePill}><Sparkles size={13} /> Prototype only</span>
        <span className={styles.labSummary}>{current.character}</span>
      </div>
    </header>
  );
}

function CommandCenter() {
  const [activeNav, setActiveNav] = useState("Overview");
  const [commandOpen, setCommandOpen] = useState(false);

  const navItems = [
    { label: "Overview", icon: LayoutGrid },
    { label: "Threats", icon: ShieldAlert, badge: "3" },
    { label: "Players", icon: Users },
    { label: "Bans", icon: Ban },
    { label: "Console", icon: Terminal },
  ];

  return (
    <div className={styles.commandTheme}>
      <div className={styles.commandAmbient} />
      <aside className={styles.commandRail}>
        <LogoMark />
        <nav aria-label="Command Center navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                className={activeNav === item.label ? styles.railButtonActive : styles.railButton}
                onClick={() => setActiveNav(item.label)}
                aria-label={item.label}
              >
                <Icon size={19} />
                {item.badge && <span>{item.badge}</span>}
              </button>
            );
          })}
        </nav>
        <div className={styles.railBottom}>
          <button type="button" className={styles.railButton} aria-label="Settings"><Settings size={19} /></button>
          <div className={styles.commandAvatar}>CL</div>
        </div>
      </aside>

      <main className={styles.commandMain}>
        <div className={styles.commandTopbar}>
          <div className={styles.commandContext}>
            <span className={styles.eyebrow}>CONTROL ROOM / {activeNav.toUpperCase()}</span>
            <button type="button" className={styles.serverSwitch}>
              Frankfurt Prime <ChevronDown size={15} />
            </button>
          </div>
          <button type="button" className={styles.commandSearch} onClick={() => setCommandOpen(true)}>
            <Search size={16} />
            <span>Search players, bans, servers…</span>
            <kbd>⌘ K</kbd>
          </button>
          <div className={styles.commandActions}>
            <button type="button" aria-label="Notifications"><Bell size={18} /><span /></button>
            <button type="button" className={styles.liveButton}><CircleDot size={14} /> Live</button>
          </div>
        </div>

        <section className={styles.commandIntro}>
          <div>
            <span className={styles.sectionKicker}><span /> ACTIVE PROTECTION</span>
            <h1>Good evening, Chris.</h1>
            <p>Your network is stable. Three incidents need your review.</p>
          </div>
          <div className={styles.commandTimestamp}>
            <strong>22:48:16</strong>
            <span>14 AUG · EUROPE/BERLIN</span>
          </div>
        </section>

        <section className={styles.commandGrid}>
          <article className={styles.threatCard}>
            <div className={styles.cardTopline}>
              <span>PROTECTION SCORE</span>
              <MoreHorizontal size={18} />
            </div>
            <div className={styles.scoreRow}>
              <strong>94<span>.8</span></strong>
              <div className={styles.scoreDelta}><ArrowDownRight size={15} /> 1.2%</div>
            </div>
            <div className={styles.scoreTrack}><span /></div>
            <div className={styles.scoreMeta}>
              <div><span>Agents</span><strong>03 / 03</strong></div>
              <div><span>Uptime</span><strong>99.98%</strong></div>
              <div><span>Latency</span><strong>24 ms</strong></div>
            </div>
            <div className={styles.pulseChart} aria-label="Protection activity chart">
              {[25, 32, 27, 44, 38, 53, 43, 69, 49, 78, 61, 84, 72, 88, 76, 92, 81, 94].map((height, index) => (
                <i key={index} style={{ height: `${height}%` }} />
              ))}
            </div>
          </article>

          <article className={styles.incidentCard}>
            <div className={styles.cardTopline}>
              <div>
                <span>INCIDENT QUEUE</span>
                <b>3 require review</b>
              </div>
              <button type="button">View all <ArrowRight size={14} /></button>
            </div>
            <div className={styles.incidentList}>
              {incidents.map((incident, index) => (
                <button key={incident.player} type="button" className={styles.incidentRow}>
                  <span className={index === 0 ? styles.incidentIconCritical : styles.incidentIcon}>
                    {index === 0 ? <Crosshair size={17} /> : <AlertTriangle size={17} />}
                  </span>
                  <span className={styles.incidentCopy}>
                    <strong>{incident.detection}</strong>
                    <small>{incident.player} · {incident.time} ago</small>
                  </span>
                  <span className={index === 0 ? styles.severityCritical : styles.severityHigh}>{incident.severity}</span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          </article>

          <article className={styles.serverStrip}>
            <div className={styles.cardTopline}>
              <div><span>SERVER FLEET</span><b>3 nodes connected</b></div>
              <button type="button"><Plus size={14} /> Add server</button>
            </div>
            <div className={styles.serverCards}>
              {servers.map((server, index) => (
                <button key={server.name} type="button" className={styles.commandServer}>
                  <span className={styles.serverGlyph}><Server size={18} /></span>
                  <span className={styles.serverCopy}>
                    <strong>{server.name}</strong>
                    <small>{server.region} · {server.players}/{server.max} players</small>
                  </span>
                  <span className={index === 2 ? styles.statusUpdate : styles.statusGood}>
                    <i /> {server.status}
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          </article>
        </section>
      </main>

      {commandOpen && (
        <div className={styles.commandOverlay} role="dialog" aria-modal="true" aria-label="Command search">
          <button className={styles.overlayClose} type="button" onClick={() => setCommandOpen(false)} aria-label="Close search"><X /></button>
          <div className={styles.commandPalette}>
            <div className={styles.paletteInput}><Search size={18} /><input autoFocus placeholder="Type a command or search…" /><kbd>ESC</kbd></div>
            <span className={styles.paletteLabel}>SUGGESTED ACTIONS</span>
            {["Open incident queue", "Search player identifier", "Run server command", "Create temporary access"].map((item, index) => (
              <button key={item} type="button"><span>{index === 0 ? <ShieldAlert size={17} /> : index === 1 ? <UserRound size={17} /> : index === 2 ? <Terminal size={17} /> : <Plus size={17} />}</span>{item}<ArrowRight size={15} /></button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Nightwatch() {
  const [range, setRange] = useState<"24h" | "7d" | "30d">("24h");
  const [notice, setNotice] = useState(false);

  return (
    <div className={styles.nightwatchTheme}>
      <header className={styles.nightwatchHeader}>
        <div className={styles.nightBrand}>
          <LogoMark compact />
          <span>WAILS</span>
        </div>
        <nav aria-label="Nightwatch navigation">
          <button className={styles.nightNavActive} type="button">Overview</button>
          <button type="button">Servers</button>
          <button type="button">Security</button>
          <button type="button">Community</button>
        </nav>
        <div className={styles.nightActions}>
          <button type="button" aria-label="Search"><Search size={18} /></button>
          <button type="button" aria-label="Notifications"><Bell size={18} /><i /></button>
          <div className={styles.nightProfile}><span>Chris</span><div>CL</div><ChevronDown size={14} /></div>
        </div>
      </header>

      <main className={styles.nightMain}>
        <section className={styles.nightHero}>
          <div className={styles.nightHeroCopy}>
            <span>THURSDAY, 14 AUGUST</span>
            <h1>Your network is<br /><em>quiet tonight.</em></h1>
            <p>All three servers are protected. We stopped 27 suspicious actions in the last 24 hours.</p>
          </div>
          <div className={styles.nightHeroStatus}>
            <div className={styles.orbitStatus}>
              <i /><i /><i />
              <span><ShieldCheck size={29} /><strong>ALL CLEAR</strong><small>LIVE PROTECTION</small></span>
            </div>
          </div>
        </section>

        <section className={styles.nightNumbers}>
          <div><span>PLAYERS ONLINE</span><strong>287</strong><small><b>+18</b> since yesterday</small></div>
          <div><span>THREATS BLOCKED</span><strong>1,284</strong><small>in the last 30 days</small></div>
          <div><span>ACTIVE SERVERS</span><strong>03</strong><small><b>100%</b> operational</small></div>
          <div><span>AVG. RESPONSE</span><strong>18<em>ms</em></strong><small>across all nodes</small></div>
        </section>

        <section className={styles.nightContent}>
          <article className={styles.activityStory}>
            <div className={styles.nightSectionHead}>
              <div><span>01</span><h2>Protection activity</h2></div>
              <div className={styles.rangePicker}>
                {(["24h", "7d", "30d"] as const).map((item) => (
                  <button key={item} type="button" className={range === item ? styles.rangeActive : ""} onClick={() => setRange(item)}>{item}</button>
                ))}
              </div>
            </div>
            <div className={styles.nightChart}>
              <div className={styles.chartLabels}><span>150</span><span>100</span><span>50</span><span>0</span></div>
              <div className={styles.chartArea}>
                <div className={styles.chartGrid}><i /><i /><i /><i /></div>
                <div className={styles.chartBars}>
                  {[31, 47, 40, 58, 52, 71, 64, 78, 60, 83, 69, 91].map((height, index) => <i key={index} style={{ height: `${height}%` }} />)}
                </div>
                <div className={styles.chartTooltip}><span>22:00</span><strong>{range === "24h" ? "127" : range === "7d" ? "842" : "3,418"} events</strong></div>
              </div>
              <div className={styles.chartTimes}><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>NOW</span></div>
            </div>
          </article>

          <article className={styles.reviewStory}>
            <div className={styles.nightSectionHead}>
              <div><span>02</span><h2>Needs attention</h2></div>
              <button type="button" className={styles.textLink}>Open inbox <ArrowRight size={14} /></button>
            </div>
            <div className={styles.reviewFeature}>
              <span className={styles.reviewNumber}>03</span>
              <div>
                <h3>Incidents are waiting<br />for your decision.</h3>
                <p>The highest-risk event was an attempted weapon injection on Frankfurt Prime.</p>
                <button type="button" onClick={() => setNotice(true)}>Review incidents <ArrowRight size={15} /></button>
              </div>
            </div>
            <div className={styles.reviewPeople}>
              <span>LAST DETECTED</span>
              <div className={styles.avatarStack}><i>NX</i><i>W4</i><i>MA</i><b>+9</b></div>
              <small>12 players flagged today</small>
            </div>
          </article>
        </section>

        <section className={styles.nightServers}>
          <div className={styles.nightSectionHead}>
            <div><span>03</span><h2>Your servers</h2></div>
            <button type="button" className={styles.textLink}>Manage fleet <ArrowRight size={14} /></button>
          </div>
          <div className={styles.nightServerTable}>
            {servers.map((server, index) => (
              <button key={server.name} type="button">
                <span className={styles.serverIndex}>0{index + 1}</span>
                <span className={styles.nightServerName}><strong>{server.name}</strong><small>{server.region}</small></span>
                <span className={styles.nightPlayers}><small>PLAYERS</small><strong>{server.players}<i> / {server.max}</i></strong></span>
                <span className={index === 2 ? styles.nightUpdating : styles.nightProtected}><i />{server.status}</span>
                <ArrowRight size={18} />
              </button>
            ))}
          </div>
        </section>
      </main>

      {notice && (
        <button type="button" className={styles.nightToast} onClick={() => setNotice(false)}>
          <span><ShieldAlert size={18} /></span>
          <span><strong>Incident inbox opened</strong><small>Prototype interaction · click to dismiss</small></span>
          <X size={15} />
        </button>
      )}
    </div>
  );
}

function SignalGrid() {
  const [streamPaused, setStreamPaused] = useState(false);
  const [activeModule, setActiveModule] = useState("FLEET");
  const streamLines = useMemo(() => [
    ["22:48:09.418", "AUTH", "session renewed", "FRA-01", "ok"],
    ["22:48:10.103", "SCAN", "weapon state delta", "player:184", "warn"],
    ["22:48:11.220", "NET", "heartbeat accepted", "LWS-02", "ok"],
    ["22:48:12.009", "BAN", "identifier matched", "license:7f2c", "danger"],
    ["22:48:13.887", "STATE", "player batch synced", "287 entities", "ok"],
  ], []);

  return (
    <div className={styles.signalTheme}>
      <header className={styles.signalHeader}>
        <div className={styles.signalBrand}><Hexagon size={22} /><strong>WAILS//OPS</strong><span>BUILD 08.14.26</span></div>
        <div className={styles.signalSystem}><i /> SYSTEM NOMINAL <span>UPTIME 09D:14H:22M</span></div>
        <div className={styles.signalClock}>22:48:16 <small>UTC+02</small></div>
      </header>

      <aside className={styles.signalSidebar}>
        <div className={styles.signalNavLabel}>MODULES</div>
        {["FLEET", "THREATS", "PLAYERS", "INTEL", "CONSOLE"].map((item, index) => {
          const icons = [Boxes, Crosshair, Users, Database, Terminal];
          const Icon = icons[index];
          return (
            <button key={item} type="button" className={activeModule === item ? styles.signalNavActive : ""} onClick={() => setActiveModule(item)}>
              <span>0{index + 1}</span><Icon size={16} />{item}{item === "THREATS" && <b>03</b>}
            </button>
          );
        })}
        <div className={styles.signalNavLabel}>NODES</div>
        {[["FRA-01", "184"], ["LWS-02", "091"], ["DEV-03", "012"]].map((node, index) => (
          <button key={node[0]} type="button" className={styles.nodeButton}><i className={index === 2 ? styles.nodeWarning : ""} /><span>{node[0]}</span><b>{node[1]}</b></button>
        ))}
        <div className={styles.signalUser}><div>CL</div><span><strong>CHRIS.L</strong><small>ADMIN / L4</small></span><MoreHorizontal size={15} /></div>
      </aside>

      <main className={styles.signalMain}>
        <div className={styles.signalTitlebar}>
          <div><span>MODULE / {activeModule}</span><h1>NETWORK OBSERVATORY</h1></div>
          <div className={styles.signalTitleActions}>
            <button type="button"><Command size={14} /> COMMAND</button>
            <button type="button"><Bell size={14} /> 03</button>
            <button type="button"><Menu size={15} /></button>
          </div>
        </div>

        <section className={styles.signalMetrics}>
          <div><span>ACTIVE ENTITIES</span><strong>0287</strong><small><i /> +16 / 1H</small></div>
          <div><span>EVENT THROUGHPUT</span><strong>8.4<em>K/S</em></strong><small>PEAK 12.1K</small></div>
          <div><span>THREAT INDEX</span><strong className={styles.signalRed}>0.42</strong><small>LOW / STABLE</small></div>
          <div><span>NETWORK LATENCY</span><strong>024<em>MS</em></strong><small>99P 41MS</small></div>
        </section>

        <section className={styles.signalGrid}>
          <article className={styles.radarPanel}>
            <div className={styles.signalPanelHead}><span>[01] NETWORK TOPOLOGY</span><button type="button">EXPAND ↗</button></div>
            <div className={styles.radarBody}>
              <div className={styles.radarMap}>
                <div className={styles.radarRings}><i /><i /><i /><span /></div>
                <div className={`${styles.radarNode} ${styles.radarNodeA}`}><b>FRA-01</b><small>184 ENT</small></div>
                <div className={`${styles.radarNode} ${styles.radarNodeB}`}><b>LWS-02</b><small>091 ENT</small></div>
                <div className={`${styles.radarNode} ${styles.radarNodeC}`}><b>DEV-03</b><small>012 ENT</small></div>
                <div className={styles.radarCore}><Shield size={23} /><span>WAILS</span></div>
              </div>
              <div className={styles.radarLegend}>
                <div><span>PACKETS / SEC</span><strong>8,402</strong></div>
                <div><span>SOCKETS</span><strong>03/03</strong></div>
                <div><span>DROPPED</span><strong>0.002%</strong></div>
              </div>
            </div>
          </article>

          <article className={styles.threatPanel}>
            <div className={styles.signalPanelHead}><span>[02] THREAT MATRIX</span><button type="button">24H <ChevronDown size={12} /></button></div>
            <div className={styles.matrixGrid}>
              {Array.from({ length: 84 }).map((_, index) => {
                const hot = [18, 19, 31, 43, 44, 45, 57, 68].includes(index);
                const warm = [7, 20, 30, 32, 42, 46, 56, 58, 69, 70].includes(index);
                return <i key={index} className={hot ? styles.matrixHot : warm ? styles.matrixWarm : ""} />;
              })}
            </div>
            <div className={styles.matrixFooter}><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>NOW</span></div>
            <div className={styles.matrixStats}><div><span>BLOCKED</span><strong>1,284</strong></div><div><span>REVIEW</span><strong>003</strong></div><div><span>FALSE +</span><strong>0.8%</strong></div></div>
          </article>

          <article className={styles.streamPanel}>
            <div className={styles.signalPanelHead}>
              <span>[03] EVENT STREAM <i className={streamPaused ? styles.streamDotPaused : styles.streamDot} /></span>
              <button type="button" onClick={() => setStreamPaused((paused) => !paused)}>{streamPaused ? "RESUME" : "PAUSE"}</button>
            </div>
            <div className={styles.streamRows}>
              {streamLines.map((line) => (
                <div key={`${line[0]}-${line[1]}`}>
                  <span>{line[0]}</span><b className={line[4] === "danger" ? styles.logDanger : line[4] === "warn" ? styles.logWarn : ""}>[{line[1]}]</b><span>{line[2]}</span><em>{line[3]}</em>
                </div>
              ))}
              {!streamPaused && <div className={styles.streamCursor}><span>22:48:14.002</span><b>[SYS]</b><span>awaiting event</span><em>_</em></div>}
            </div>
          </article>

          <article className={styles.incidentPanel}>
            <div className={styles.signalPanelHead}><span>[04] PRIORITY QUEUE</span><button type="button">ALL 03 →</button></div>
            {incidents.map((incident, index) => (
              <button type="button" key={incident.player} className={styles.signalIncident}>
                <span>0{index + 1}</span><i className={index === 0 ? styles.incidentCriticalBar : ""} />
                <div><strong>{incident.detection.toUpperCase()}</strong><small>{incident.player} / {incident.time}</small></div>
                <b>{index === 0 ? "P0" : "P1"}</b>
              </button>
            ))}
          </article>
        </section>
      </main>
    </div>
  );
}

export default function UiLabPage() {
  const [concept, setConcept] = useState<ConceptId>("command");

  return (
    <div className={styles.labPage}>
      <ConceptPicker active={concept} onChange={setConcept} />
      <div className={styles.previewFrame}>
        {concept === "command" && <CommandCenter />}
        {concept === "nightwatch" && <Nightwatch />}
        {concept === "signal" && <SignalGrid />}
      </div>
      <footer className={styles.labFooter}>
        <span>Three directions. One future Wails panel.</span>
        <span>Use the selector above to compare the complete application shells.</span>
      </footer>
    </div>
  );
}
