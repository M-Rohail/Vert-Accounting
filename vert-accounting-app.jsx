import React, { useState, useMemo, useRef, useEffect } from "react";
import Papa from "papaparse";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Area, AreaChart } from "recharts";

/* ================= helpers ================= */
const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[£,]/g, "")); return isNaN(n) ? 0 : n; };
const gbp = (v) => "£" + (v ?? 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const gbpK = (v) => "£" + (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + "M" : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + "K" : v.toFixed(0));
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const fmtD = (d) => d.getDate() + " " + MONTHS[d.getMonth()].slice(0, 3) + " " + d.getFullYear();

function periodInfo(d, mode) {
  if (mode === "weekly") {
    const mon = new Date(d); mon.setHours(0,0,0,0); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    const t = new Date(Date.UTC(mon.getFullYear(), mon.getMonth(), mon.getDate() + 3));
    const w = Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
    return { key: mon.toISOString().slice(0, 10), label: `Week ${w} · ${fmtD(mon)} – ${fmtD(sun)}`, start: mon, end: sun };
  }
  if (mode === "biweekly") {
    const mon = new Date(d); mon.setHours(0,0,0,0); mon.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const epoch = new Date(Date.UTC(2018, 0, 1)); // a Monday, used as a fixed anchor for 2-week cycles
    const weeksSinceEpoch = Math.round((mon - epoch) / (7 * 864e5));
    const shift = ((weeksSinceEpoch % 2) + 2) % 2;
    const start = new Date(mon); start.setDate(mon.getDate() - shift * 7);
    const end = new Date(start); end.setDate(start.getDate() + 13);
    return { key: start.toISOString().slice(0, 10), label: `${fmtD(start)} – ${fmtD(end)}`, start, end };
  }
  if (mode === "monthly")
    return { key: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), label: MONTHS[d.getMonth()] + " " + d.getFullYear() };
  const q = Math.floor(d.getMonth() / 3) + 1;
  return { key: d.getFullYear() + "-Q" + q, label: "Q" + q + " " + d.getFullYear() };
}

function employeeCosts(employees, completed) {
  const dated = completed.filter((r) => r.date);
  const out = {};
  Object.entries(employees).forEach(([name, e]) => {
    if (!e?.on) return;
    const jobs = dated.filter((r) => r.driver === name);
    if (!jobs.length) { out[name] = { periods: 0, days: 0, cost: 0, income: 0, profit: 0 }; return; }
    const freq = e.freq || "weekly";
    const daysByPeriod = new Map();
    jobs.forEach((r) => {
      const p = periodInfo(r.date, freq);
      if (!daysByPeriod.has(p.key)) daysByPeriod.set(p.key, new Set());
      daysByPeriod.get(p.key).add(r.date.toDateString());
    });
    let days = 0;
    daysByPeriod.forEach((set) => { days += set.size; });
    const cost = days * (e.wage || 0);
    const income = days * (e.shiftRate || 0);
    out[name] = { periods: daysByPeriod.size, days, cost, income, profit: income - cost };
  });
  return out;
}

/* ================= local persistence ================= */
const STORAGE_KEY = "vert-accounting-data-v1";
const AUTH_KEY = "vert-accounting-auth-v1";
const ACCESS_PASSWORD = "qwerty";

function saveStoredData(rows, fileNames) {
  try {
    const rowsOut = rows.map((r) => ({ ...r, date: r.date ? r.date.toISOString() : null }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ fileNames, rows: rowsOut }));
  } catch {
    // localStorage unavailable or quota exceeded — data just won't persist across reloads
  }
}

function loadStoredData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return {
      fileNames: parsed.fileNames || [],
      rows: (parsed.rows || []).map((r) => ({ ...r, date: r.date ? new Date(r.date) : null })),
    };
  } catch {
    return null;
  }
}

function mergeRows(existing, incoming) {
  const map = new Map(existing.map((r) => [r.id, r]));
  incoming.forEach((r) => map.set(r.id, r));
  return [...map.values()];
}

function parseRows(data) {
  return data.map((r) => {
    const dtRaw = r["Scheduled Time"] && r["Scheduled Time"] !== "--" ? r["Scheduled Time"] : r["Created Date"];
    const d = dtRaw ? new Date(String(dtRaw).replace(" ", "T")) : null;
    return {
      id: r["id"], ref: r["Business Booking ID"] || r["id"] || "",
      status: (r["Status"] || "").trim().toLowerCase(),
      biz: ((r["Business Name"] || "OTHER").trim().toUpperCase()) || "OTHER",
      driver: (r["Driver"] || "--").trim(),
      client: (r["Client"] || "").trim(),
      pickup: (r["PickUp Address"] || "--").split(",")[0].trim(),
      drop: (r["DropOff Address"] || "--").split(",")[0].trim(),
      paid: num(r["Paid"]), vat: num(r["Vat"]), est: num(r["Estimate Price"]),
      dpaid: num(r["Driver Paid"]), dpa: num(r["Driver P/A"]),
      date: d && !isNaN(d) ? d : null,
    };
  }).filter((r) => r.status);
}

const isNoShow = (r) => ["no_show", "no-show", "noshow", "no show"].includes(r.status);

/* ================= tiny UI atoms ================= */
const Card = ({ children, className = "", ...rest }) => (
  <div className={"bg-slate-800 border border-slate-700 rounded-xl p-4 " + className} {...rest}>{children}</div>
);
const H = ({ children }) => (
  <div className="uppercase tracking-widest text-xs font-semibold text-slate-400 mb-3">{children}</div>
);
const Chip = ({ on, onClick, children }) => (
  <button onClick={onClick} className={"px-3 py-1 rounded-md text-xs font-mono border transition " +
    (on ? "bg-emerald-500 border-emerald-500 text-slate-900 font-semibold" : "bg-slate-800 border-slate-600 text-slate-300 hover:border-emerald-500")}>
    {children}</button>
);
const Sel = (props) => (
  <select {...props} className={"bg-slate-800 border border-slate-600 text-slate-200 rounded-md px-2 py-1.5 text-xs font-mono " + (props.className || "")} />
);
const Inp = (props) => (
  <input {...props} className={"bg-slate-900 border border-slate-600 text-slate-200 rounded-md px-2 py-1.5 text-xs w-full " + (props.className || "")} />
);

/* ================= main app ================= */
export default function App() {
  const [rows, setRows] = useState([]);
  const [fileNames, setFileNames] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [tab, setTab] = useState("overview");
  const [employees, setEmployees] = useState({});
  const fileRef = useRef(null);
  const addFileRef = useRef(null);

  useEffect(() => {
    if (localStorage.getItem(AUTH_KEY) === "1") setAuthed(true);
    const saved = loadStoredData();
    if (saved && saved.rows.length) { setRows(saved.rows); setFileNames(saved.fileNames); }
    setLoaded(true);
  }, []);

  const lock = () => { localStorage.removeItem(AUTH_KEY); setAuthed(false); };

  const onFile = (file) => {
    Papa.parse(file, {
      header: true, skipEmptyLines: true,
      complete: (res) => {
        const parsed = parseRows(res.data);
        if (!parsed.length) { alert("No rows found — is this the right CSV?"); return; }
        const merged = mergeRows(rows, parsed);
        const names = fileNames.includes(file.name) ? fileNames : [...fileNames, file.name];
        setRows(merged); setFileNames(names);
        saveStoredData(merged, names);
      },
    });
  };

  const clearData = () => {
    if (!window.confirm("Clear all saved order data from this browser? This can't be undone.")) return;
    localStorage.removeItem(STORAGE_KEY);
    setRows([]); setFileNames([]);
  };

  if (!loaded) return null;
  if (!authed) return <PasswordGate onSuccess={() => { localStorage.setItem(AUTH_KEY, "1"); setAuthed(true); }} />;
  if (!rows.length) return <UploadScreen fileRef={fileRef} onFile={onFile} />;

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 p-4 md:p-6" style={{ fontFamily: "system-ui, sans-serif" }}>
      <style>{`@media print { .no-print{display:none!important} .print-area{display:block!important} body{background:white} }`}</style>
      <div className="no-print">
        <header className="flex items-baseline gap-3 mb-4 flex-wrap">
          <span className="text-2xl font-bold tracking-widest text-emerald-400">VERT LONDON</span>
          <span className="uppercase tracking-widest text-xs text-slate-400">Accounting</span>
          <span className="ml-auto font-mono text-xs text-slate-400">{fileNames.join(", ") || "saved data"} · {rows.length} orders</span>
          <input ref={addFileRef} type="file" accept=".csv" className="hidden" onChange={(e) => e.target.files[0] && onFile(e.target.files[0])} />
          <button onClick={() => addFileRef.current?.click()} className="text-xs border border-slate-600 rounded-md px-3 py-1 hover:border-emerald-500">Add CSV</button>
          <button onClick={clearData} className="text-xs border border-slate-600 rounded-md px-3 py-1 hover:border-red-500 text-red-300">Clear saved data</button>
          <button onClick={lock} className="text-xs border border-slate-600 rounded-md px-3 py-1 hover:border-emerald-500">Lock</button>
        </header>
        <nav className="flex gap-2 mb-5">
          {[["overview","Overview"],["chauffeurs","Chauffeurs"],["employees","Employees"]].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={"px-4 py-1.5 rounded-lg text-sm uppercase tracking-wider border " +
              (tab === k ? "border-emerald-500 text-emerald-300 bg-emerald-500/10" : "border-slate-700 text-slate-400 hover:text-slate-200")}>{l}</button>
          ))}
        </nav>
      </div>
      {tab === "overview" && <Overview rows={rows} employees={employees} />}
      {tab === "chauffeurs" && <Chauffeurs rows={rows} employees={employees} />}
      {tab === "employees" && <Employees rows={rows} employees={employees} setEmployees={setEmployees} />}
    </div>
  );
}

function PasswordGate({ onSuccess }) {
  const [pw, setPw] = useState("");
  const [error, setError] = useState(false);
  const submit = (e) => {
    e.preventDefault();
    if (pw === ACCESS_PASSWORD) onSuccess();
    else { setError(true); setPw(""); }
  };
  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 flex items-center justify-center p-6">
      <form onSubmit={submit} className="max-w-sm w-full text-center border border-slate-700 rounded-2xl p-10 bg-slate-800">
        <div className="text-2xl font-bold tracking-widest text-emerald-400 mb-1">VERT LONDON</div>
        <div className="uppercase tracking-widest text-xs text-slate-400 mb-6">Accounting Dashboard</div>
        <Inp type="password" autoFocus placeholder="Password" value={pw}
          onChange={(e) => { setPw(e.target.value); setError(false); }} className="text-center" />
        {error && <p className="text-xs text-red-400 mt-2">Incorrect password.</p>}
        <button type="submit" className="w-full mt-4 bg-emerald-500 text-slate-900 font-semibold rounded-md py-2 text-sm">Unlock</button>
      </form>
    </div>
  );
}

function UploadScreen({ fileRef, onFile }) {
  const [drag, setDrag] = useState(false);
  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 flex items-center justify-center p-6">
      <div
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); }}
        className={"max-w-xl w-full text-center border-2 border-dashed rounded-2xl p-14 cursor-pointer transition " +
          (drag ? "border-emerald-500 bg-emerald-500/5" : "border-slate-600")}
      >
        <div className="text-3xl font-bold tracking-widest text-emerald-400 mb-1">VERT LONDON</div>
        <div className="uppercase tracking-widest text-xs text-slate-400 mb-6">Accounting Dashboard</div>
        <p className="text-slate-300">Drop your <span className="font-mono text-emerald-300">OrdersCSV</span> export here, or click to browse.</p>
        <p className="text-xs text-slate-500 mt-4 font-mono">Runs entirely in your browser — nothing is uploaded.</p>
        <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={(e) => e.target.files[0] && onFile(e.target.files[0])} />
      </div>
    </div>
  );
}

/* ================= Overview ================= */
function Overview({ rows, employees }) {
  const [month, setMonth] = useState("");
  const [drill, setDrill] = useState(null);

  const months = useMemo(() => {
    const m = new Map();
    rows.forEach((r) => { if (r.date) { const p = periodInfo(r.date, "monthly"); if (!m.has(p.key)) m.set(p.key, p.label); } });
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [rows]);

  const scoped = useMemo(() => (
    month ? rows.filter((r) => r.date && periodInfo(r.date, "monthly").key === month) : rows
  ), [rows, month]);

  const stats = useMemo(() => {
    const isEmp = (n) => !!employees[n]?.on;
    const by = (s) => scoped.filter((r) => r.status === s);
    const fullFare = (r) => r.paid || r.est;
    const noShowFee = (r) => r.paid || r.est * 0.6;
    const stat = (arr, revFn = fullFare) => {
      const rev = arr.reduce((a, r) => a + revFn(r), 0);
      return { rides: arr.length, rev, avg: arr.length ? rev / arr.length : 0 };
    };
    const completed = by("completed");
    const clientCancel = by("client_canceled");
    const driverCancel = by("driver_canceled");
    const providerCancel = by("provider_canceled");
    const noShowRows = scoped.filter(isNoShow);
    const completedEarn = completed.reduce((a, r) => a + r.paid, 0);
    const noShowRev = noShowRows.reduce((a, r) => a + noShowFee(r), 0);
    const earn = completedEarn + noShowRev;
    const freelancePay = completed.reduce((a, r) => a + (isEmp(r.driver) ? 0 : r.dpaid + r.dpa), 0);
    const empCost = Object.values(employeeCosts(employees, completed)).reduce((a, c) => a + c.cost, 0);
    const dpay = freelancePay + empCost;
    const bizMap = new Map();
    completed.forEach((r) => {
      if (!bizMap.has(r.biz)) bizMap.set(r.biz, { rides: 0, rev: 0, dpay: 0 });
      const g = bizMap.get(r.biz); g.rides++; g.rev += r.paid; g.dpay += isEmp(r.driver) ? 0 : r.dpaid + r.dpa;
    });
    const biz = [...bizMap.entries()].map(([name, g]) => ({ name, ...g, profit: g.rev - g.dpay })).sort((a, b) => b.rev - a.rev);
    return {
      cards: [
        { t: "Business Received", ...stat(scoped), rows: scoped, revFn: fullFare, c: "border-sky-400" },
        { t: "Business Attained", ...stat(completed), rows: completed, revFn: fullFare, c: "border-emerald-500" },
        { t: "No Show (60%)", ...stat(noShowRows, noShowFee), rows: noShowRows, revFn: noShowFee, c: "border-purple-400" },
        { t: "Client Canceled", ...stat(clientCancel), rows: clientCancel, revFn: fullFare, c: "border-amber-400" },
        { t: "Driver Canceled", ...stat(driverCancel), rows: driverCancel, revFn: fullFare, c: "border-red-400" },
        { t: "Provider Canceled", ...stat(providerCancel), rows: providerCancel, revFn: fullFare, c: "border-red-400" },
      ],
      earn, completedEarn, noShowRev, dpay, freelancePay, empCost, profit: earn - dpay, biz,
    };
  }, [scoped, employees]);

  const monthlyRows = useMemo(() => {
    const isEmp = (n) => !!employees[n]?.on;
    const completedAll = rows.filter((r) => r.status === "completed" && r.date);
    const m = new Map();
    completedAll.forEach((r) => {
      const p = periodInfo(r.date, "monthly");
      if (!m.has(p.key)) m.set(p.key, { label: p.label, jobs: [] });
      m.get(p.key).jobs.push(r);
    });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, g]) => {
      const rev = g.jobs.reduce((a, r) => a + r.paid, 0);
      const freelancePay = g.jobs.reduce((a, r) => a + (isEmp(r.driver) ? 0 : r.dpaid + r.dpa), 0);
      const empCost = Object.values(employeeCosts(employees, g.jobs)).reduce((a, c) => a + c.cost, 0);
      return { key, label: g.label, rides: g.jobs.length, rev, dpay: freelancePay + empCost, profit: rev - freelancePay - empCost };
    });
  }, [rows, employees]);

  const chart = useMemo(() => monthlyRows.map((m) => {
    const [y, mo] = m.key.split("-");
    return { name: MONTHS[+mo - 1].slice(0, 3) + " " + y.slice(2), rev: +m.rev.toFixed(0) };
  }), [monthlyRows]);

  const monthLabel = month ? months.find(([k]) => k === month)?.[1] : "All time";
  const drillCard = stats.cards.find((c) => c.t === drill);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <H>Overview</H>
        <Sel value={month} onChange={(e) => setMonth(e.target.value)} className="ml-2">
          <option value="">All time</option>
          {months.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Sel>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {stats.cards.map((c) => (
          <Card key={c.t} onClick={() => setDrill(drill === c.t ? null : c.t)}
            className={"border-l-4 cursor-pointer transition hover:brightness-110 " + c.c + (drill === c.t ? " ring-1 ring-emerald-400" : "")}>
            <div className="uppercase tracking-wider text-[11px] text-slate-400">{c.t}</div>
            <div className="font-mono text-xl font-semibold mt-1">{gbpK(c.rev)}</div>
            <div className="font-mono text-[11px] text-slate-400 mt-1">{c.rides.toLocaleString()} rides · avg £{c.avg.toFixed(2)}</div>
          </Card>
        ))}
      </div>
      {drillCard && (
        <Card>
          <div className="flex items-center justify-between mb-3">
            <H>{drillCard.t} — {drillCard.rides.toLocaleString()} jobs</H>
            <button onClick={() => setDrill(null)} className="text-xs border border-slate-600 rounded-md px-3 py-1 hover:border-emerald-500">Close</button>
          </div>
          <Tbl head={["Date", "Business", "Client", "Driver", "Journey", "Amount"]}
            rows={[...drillCard.rows].sort((a, b) => (b.date?.getTime() || 0) - (a.date?.getTime() || 0)).map((r) => [
              r.date ? fmtD(r.date) : "—", r.biz, r.client || "—", r.driver, r.pickup + " → " + r.drop, gbp(drillCard.revFn(r)),
            ])}
            total={["Total (" + drillCard.rides.toLocaleString() + " jobs)", "", "", "", "", gbp(drillCard.rev)]} />
        </Card>
      )}
      <div className="grid md:grid-cols-3 gap-4">
        <Card>
          <H>Profit Summary — {monthLabel} (completed)</H>
          {[["Earnings", stats.completedEarn, "text-sky-300"], ["No-show fees (60%)", stats.noShowRev, "text-purple-300"], ["Freelance driver pay", stats.freelancePay, "text-slate-200"], ["Employee wages (est.)", stats.empCost, "text-amber-300"], ["Rides profit", stats.profit, stats.profit >= 0 ? "text-emerald-400" : "text-red-400"]].map(([n, v, c]) => (
            <div key={n} className="flex justify-between py-2 border-b border-dashed border-slate-700 last:border-0 font-mono text-sm">
              <span className="text-slate-400">{n}</span><span className={"font-semibold " + c}>{gbp(v)}</span>
            </div>
          ))}
          <div className="h-2 rounded bg-slate-700 mt-3 flex overflow-hidden">
            <div className="bg-red-400" style={{ width: `${stats.earn ? Math.min(100, (stats.dpay / stats.earn) * 100) : 0}%` }} />
            <div className="bg-emerald-500" style={{ width: `${stats.earn ? Math.max(0, (stats.profit / stats.earn) * 100) : 0}%` }} />
          </div>
        </Card>
        <Card className="md:col-span-2">
          <H>Monthly Revenue — completed rides</H>
          <div style={{ height: 210 }}>
            <ResponsiveContainer>
              <AreaChart data={chart} margin={{ top: 5, right: 10, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fill: "#94a3b8", fontSize: 11 }} />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} tickFormatter={gbpK} width={55} />
                <Tooltip formatter={(v) => gbp(v)} contentStyle={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 8 }} labelStyle={{ color: "#e2e8f0" }} />
                <Area type="monotone" dataKey="rev" stroke="#38bdf8" fill="#38bdf833" strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
      <Card>
        <H>Business-wise Analysis — {monthLabel} (completed)</H>
        <Tbl head={["Business", "Rides", "Revenue", "Driver Pay", "Profit"]}
          rows={stats.biz.map((g) => [g.name, g.rides, gbp(g.rev), gbp(g.dpay), <Money key="p" v={g.profit} />])}
          total={["Total", stats.biz.reduce((a, g) => a + g.rides, 0), gbp(stats.completedEarn), gbp(stats.freelancePay), <Money key="t" v={stats.completedEarn - stats.freelancePay} />]} />
        {stats.empCost > 0 && <p className="text-[11px] text-slate-500 mt-2">Employee wages ({gbp(stats.empCost)}) are a fixed cost and aren't split by business — they're deducted in the Profit Summary.</p>}
      </Card>
      <Card>
        <H>Month-by-Month Comparison (completed)</H>
        <Tbl head={["Month", "Rides", "Revenue", "Driver Pay", "Profit"]}
          rows={monthlyRows.map((m) => [m.label, m.rides, gbp(m.rev), gbp(m.dpay), <Money key="p" v={m.profit} />])}
          total={["Total", monthlyRows.reduce((a, m) => a + m.rides, 0), gbp(monthlyRows.reduce((a, m) => a + m.rev, 0)),
            gbp(monthlyRows.reduce((a, m) => a + m.dpay, 0)), <Money key="t" v={monthlyRows.reduce((a, m) => a + m.profit, 0)} />]} />
      </Card>
    </div>
  );
}

const Money = ({ v }) => <span className={v >= 0 ? "text-emerald-400" : "text-red-400"}>{gbp(v)}</span>;
function Tbl({ head, rows, total, onRowClick }) {
  return (
    <div className="overflow-auto max-h-96">
      <table className="w-full font-mono text-xs">
        <thead><tr>{head.map((h, i) => (
          <th key={h} className={"uppercase tracking-wider text-[11px] text-slate-400 py-2 px-2 border-b border-slate-700 " + (i === 0 ? "text-left" : "text-right")}>{h}</th>
        ))}</tr></thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} onClick={onRowClick ? () => onRowClick(ri) : undefined} className={onRowClick ? "cursor-pointer hover:bg-sky-500/5" : ""}>
              {r.map((c, ci) => <td key={ci} className={"py-1.5 px-2 border-b border-slate-800 " + (ci === 0 ? "text-left" : "text-right")}>{c}</td>)}
            </tr>
          ))}
          {total && <tr className="font-semibold">{total.map((c, ci) => <td key={ci} className={"py-2 px-2 border-t-2 border-slate-600 " + (ci === 0 ? "text-left" : "text-right")}>{c}</td>)}</tr>}
        </tbody>
      </table>
    </div>
  );
}

/* ================= Chauffeurs ================= */
function Chauffeurs({ rows, employees }) {
  const [driver, setDriver] = useState("");
  const [period, setPeriod] = useState("weekly");
  const [open, setOpen] = useState({});
  const isEmp = (n) => !!employees[n]?.on;
  const completed = useMemo(() => rows.filter((r) => r.status === "completed" && r.date), [rows]);
  const drivers = useMemo(() => [...new Set(completed.map((r) => r.driver).filter((d) => d && d !== "--"))].sort(), [completed]);

  const byDriver = (jobs) => {
    const m = new Map();
    jobs.forEach((r) => {
      if (!m.has(r.driver)) m.set(r.driver, { jobs: 0, rev: 0, dpay: 0, days: new Set() });
      const g = m.get(r.driver); g.jobs++; g.rev += r.paid; g.dpay += r.dpaid + r.dpa;
      if (r.date) g.days.add(r.date.toDateString());
    });
    return [...m.entries()].map(([name, g]) => ({ name, ...g, profit: g.rev - g.dpay })).sort((a, b) => b.jobs - a.jobs);
  };

  const overviewByPeriod = useMemo(() => {
    const pm = new Map();
    completed.forEach((r) => {
      const p = periodInfo(r.date, period);
      if (!pm.has(p.key)) pm.set(p.key, { label: p.label, jobs: [] });
      pm.get(p.key).jobs.push(r);
    });
    return [...pm.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([key, g]) => ({
      key, label: g.label, drivers: byDriver(g.jobs),
      totalJobs: g.jobs.length, totalRev: g.jobs.reduce((a, r) => a + r.paid, 0),
    }));
  }, [completed, period]);

  const mine = useMemo(() => {
    if (!driver) return null;
    const pm = new Map();
    completed.filter((r) => r.driver === driver).forEach((r) => {
      const p = periodInfo(r.date, period);
      if (!pm.has(p.key)) pm.set(p.key, { label: p.label, jobs: [], rev: 0, dpay: 0 });
      const g = pm.get(p.key); g.jobs.push(r); g.rev += r.paid; g.dpay += r.dpaid + r.dpa;
    });
    return [...pm.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [completed, driver, period]);

  return (
    <Card>
      <div className="flex flex-wrap gap-2 items-center mb-4">
        <H>Chauffeurs</H>
        <Sel value={driver} onChange={(e) => { setDriver(e.target.value); setOpen({}); }} className="ml-2">
          <option value="">All chauffeurs</option>
          {drivers.map((d) => <option key={d}>{d}</option>)}
        </Sel>
        {["weekly", "monthly", "quarterly"].map((p) => (
          <Chip key={p} on={period === p} onClick={() => { setPeriod(p); setOpen({}); }}>{p}</Chip>
        ))}
      </div>
      {!driver ? (
        <div className="space-y-1">
          {overviewByPeriod.map((p, i) => {
            const isOpen = open[p.key] !== undefined ? open[p.key] : i === 0;
            return (
              <div key={p.key}>
                <div onClick={() => setOpen((o) => ({ ...o, [p.key]: !isOpen }))}
                  className="flex justify-between items-center bg-slate-700/40 rounded-md px-3 py-2 cursor-pointer hover:bg-slate-700/70 font-mono text-xs">
                  <span><span className="text-emerald-400 mr-2">{isOpen ? "▾" : "▸"}</span>{p.label}</span>
                  <span className="flex gap-4">
                    <span className="text-slate-400">{p.totalJobs} jobs</span>
                    <span>{gbp(p.totalRev)}</span>
                  </span>
                </div>
                {isOpen && (() => {
                  const withCost = p.drivers.map((g) => {
                    if (!isEmp(g.name)) return { ...g, isEmp: false };
                    const e = employees[g.name];
                    const daysWorked = g.days.size;
                    const wageCost = daysWorked * (e.wage || 0);
                    const blacklaneRev = daysWorked * (e.shiftRate || 0);
                    return { ...g, isEmp: true, daysWorked, wageCost, empProfit: blacklaneRev - wageCost };
                  });
                  return (
                    <div className="pt-1 pb-2">
                      <Tbl head={["Chauffeur", "Jobs", "Revenue", "Driver Pay", "Profit"]}
                        rows={withCost.map((g) => g.isEmp
                          ? [<span key="n" className="text-emerald-300">▸ {g.name} <span className="text-amber-300 text-[10px] border border-amber-400/50 rounded px-1 ml-1">EMPLOYEE</span></span>,
                             g.jobs, <span key="r" className="text-slate-600">—</span>,
                             <span key="w" className="text-amber-300">{gbp(g.wageCost)} ({g.daysWorked}d)</span>,
                             <Money key="p" v={g.empProfit} />]
                          : [<span key="n" className="text-emerald-300">▸ {g.name}</span>, g.jobs, gbp(g.rev), gbp(g.dpay), <Money key="p" v={g.profit} />])}
                        onRowClick={(ri) => { setDriver(withCost[ri].name); setOpen({}); }}
                        total={["Total (" + withCost.length + ")", withCost.reduce((a, g) => a + g.jobs, 0),
                          gbp(withCost.reduce((a, g) => a + (g.isEmp ? 0 : g.rev), 0)),
                          gbp(withCost.reduce((a, g) => a + (g.isEmp ? g.wageCost : g.dpay), 0)),
                          <Money key="t" v={withCost.reduce((a, g) => a + (g.isEmp ? g.empProfit : g.profit), 0)} />]} />
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      ) : (        <div className="space-y-1">
          {isEmp(driver) && (
            <p className="text-[11px] text-amber-300 mb-2">
              {driver} is a salaried employee — paid {gbp(employees[driver].wage || 0)} per day worked ({employees[driver].freq} pay cycle),
              while Blacklane pays {gbp(employees[driver].shiftRate || 0)} per shift. Per-job pay doesn't apply; profit per shift/period is Blacklane's rate minus the wage.
            </p>
          )}
          {mine.map(([k, g]) => {
            const e = isEmp(driver) ? employees[driver] : null;
            const daysWorked = e ? new Set(g.jobs.map((r) => r.date.toDateString())).size : 0;
            const wageCost = daysWorked * (e?.wage || 0);
            const blacklaneRev = daysWorked * (e?.shiftRate || 0);
            const shifts = e
              ? [...g.jobs.reduce((m, r) => {
                  const day = r.date.toDateString();
                  if (!m.has(day)) m.set(day, []);
                  m.get(day).push(r);
                  return m;
                }, new Map())].sort((a, b) => new Date(a[0]) - new Date(b[0]))
              : null;
            return (
            <div key={k}>
              <div onClick={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}
                className="flex justify-between items-center bg-slate-700/40 rounded-md px-3 py-2 cursor-pointer hover:bg-slate-700/70 font-mono text-xs">
                <span><span className="text-emerald-400 mr-2">{open[k] ? "▾" : "▸"}</span>{g.label}</span>
                <span className="flex gap-4">
                  <span className="text-slate-400">{g.jobs.length} jobs</span>
                  {e ? (
                    <><span className="text-sky-300">Blacklane {gbp(blacklaneRev)}</span><span className="text-amber-300">wage {gbp(wageCost)} ({daysWorked}d)</span><Money v={blacklaneRev - wageCost} /></>
                  ) : (
                    <><span>{gbp(g.rev)}</span><span className="text-slate-400">pay {gbp(g.dpay)}</span><Money v={g.rev - g.dpay} /></>
                  )}
                </span>
              </div>
              {open[k] && (e ? (
                shifts.map(([day, dayJobs]) => {
                  const dayBlacklane = e.shiftRate || 0;
                  const dayWage = e.wage || 0;
                  return (
                    <div key={day} className="px-6 py-1 border-b border-dashed border-slate-800">
                      <div className="flex justify-between font-mono text-[11px] text-slate-300">
                        <span>{fmtD(new Date(day))} · {dayJobs.length} jobs (shift)</span>
                        <span className="flex gap-3">
                          <span className="text-sky-300">Blacklane {gbp(dayBlacklane)}</span>
                          <span className="text-amber-300">wage {gbp(dayWage)}</span>
                          <Money v={dayBlacklane - dayWage} />
                        </span>
                      </div>
                      {dayJobs.sort((a, b) => a.date - b.date).map((r, i) => (
                        <div key={i} className="flex justify-between font-mono text-[10px] text-slate-500 pl-4 py-0.5">
                          <span>{r.biz} · {r.client || "—"} · {r.pickup} → {r.drop}</span>
                        </div>
                      ))}
                    </div>
                  );
                })
              ) : (
                g.jobs.sort((a, b) => a.date - b.date).map((r, i) => (
                  <div key={i} className="flex justify-between font-mono text-[11px] text-slate-400 px-6 py-1 border-b border-dashed border-slate-800">
                    <span>{fmtD(r.date)} · {r.client || "—"} · {r.pickup} → {r.drop}</span>
                    <span>{gbp(r.paid)} <span className="text-slate-500">/ pay {gbp(r.dpaid + r.dpa)}</span></span>
                  </div>
                ))
              ))}
            </div>
          );})}
        </div>
      )}
    </Card>
  );
}

/* ================= Employees ================= */
function Employees({ rows, employees, setEmployees }) {
  const completed = useMemo(() => rows.filter((r) => r.status === "completed" && r.date), [rows]);
  const drivers = useMemo(() => {
    const m = new Map();
    completed.forEach((r) => { if (r.driver && r.driver !== "--") m.set(r.driver, (m.get(r.driver) || 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [completed]);
  const costs = useMemo(() => employeeCosts(employees, completed), [employees, completed]);
  const set = (name, patch) =>
    setEmployees((e) => ({ ...e, [name]: { on: false, freq: "weekly", wage: 0, shiftRate: 0, ...e[name], ...patch } }));

  const impRef = useRef(null);
  const exportSettings = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(employees, null, 2)], { type: "application/json" }));
    a.download = "vert-employees.json"; a.click();
  };
  const importSettings = (file) => {
    const fr = new FileReader();
    fr.onload = () => { try { setEmployees(JSON.parse(fr.result)); } catch { alert("Not a valid settings file."); } };
    fr.readAsText(file);
  };

  const totalCost = Object.values(costs).reduce((a, c) => a + c.cost, 0);
  const totalProfit = Object.values(costs).reduce((a, c) => a + c.profit, 0);

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <H>Employees</H>
        <button onClick={exportSettings} className="ml-auto text-xs border border-slate-600 rounded-md px-3 py-1 hover:border-emerald-500">Save settings file</button>
        <button onClick={() => impRef.current?.click()} className="text-xs border border-slate-600 rounded-md px-3 py-1 hover:border-emerald-500">Load settings file</button>
        <input ref={impRef} type="file" accept=".json" className="hidden" onChange={(e) => e.target.files[0] && importSettings(e.target.files[0])} />
      </div>
      <p className="text-xs text-slate-400 mb-4">
        Tick a chauffeur to treat them as a salaried employee. Their per-job pay and profit are hidden everywhere,
        and instead they're paid a daily wage for every day they have a completed job. Set a pay cycle (weekly / 2-weekly / monthly)
        and the total is calculated automatically by counting the distinct days worked in each period. Enter each chauffeur's
        <b> Blacklane shift rate</b> — the flat amount Blacklane pays per shift — to see the profit (Blacklane rate minus wage) per shift.
        Settings reset when you close the page — use <b>Save settings file</b> once and load it back next time.
      </p>
      <div className="overflow-auto max-h-[480px]">
        <table className="w-full font-mono text-xs">
          <thead><tr>
            {["Chauffeur","Jobs","Employee?","Pay cycle","Daily wage (£)","Blacklane rate (£)","Days worked","Est. wages","Est. profit"].map((h, i) => (
              <th key={h} className={"uppercase tracking-wider text-[11px] text-slate-400 py-2 px-2 border-b border-slate-700 " + (i === 0 ? "text-left" : "text-right")}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {drivers.map(([name, jobs]) => {
              const e = employees[name] || {};
              const c = costs[name];
              return (
                <tr key={name} className={e.on ? "bg-amber-400/5" : ""}>
                  <td className="py-1.5 px-2 border-b border-slate-800">{name} {e.on && <span className="text-amber-300 text-[10px] border border-amber-400/50 rounded px-1 ml-1">EMPLOYEE</span>}</td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">{jobs}</td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">
                    <input type="checkbox" checked={!!e.on} onChange={(ev) => set(name, { on: ev.target.checked })} />
                  </td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">
                    <Sel value={e.freq || "weekly"} disabled={!e.on} onChange={(ev) => set(name, { freq: ev.target.value })}>
                      <option value="weekly">weekly</option><option value="biweekly">2-weekly</option><option value="monthly">monthly</option>
                    </Sel>
                  </td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">
                    <input type="number" min="0" disabled={!e.on} value={e.wage || ""} placeholder="0"
                      onChange={(ev) => set(name, { wage: +ev.target.value || 0 })}
                      className="bg-slate-900 border border-slate-600 rounded-md px-2 py-1 w-24 text-right disabled:opacity-30" />
                  </td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">
                    <input type="number" min="0" disabled={!e.on} value={e.shiftRate || ""} placeholder="0"
                      onChange={(ev) => set(name, { shiftRate: +ev.target.value || 0 })}
                      className="bg-slate-900 border border-slate-600 rounded-md px-2 py-1 w-24 text-right disabled:opacity-30" />
                  </td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right text-slate-400">{e.on && c ? c.days + " days (" + c.periods + " " + (e.freq === "monthly" ? "mo" : e.freq === "biweekly" ? "2wk" : "wk") + ")" : "—"}</td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">{e.on && c ? gbp(c.cost) : "—"}</td>
                  <td className="py-1.5 px-2 border-b border-slate-800 text-right">{e.on && c ? <Money v={c.profit} /> : "—"}</td>
                </tr>
              );
            })}
            <tr className="font-semibold"><td className="py-2 px-2 border-t-2 border-slate-600" colSpan={7}>Total estimated employee wages / Blacklane profit</td>
              <td className="py-2 px-2 border-t-2 border-slate-600 text-right text-amber-300">{gbp(totalCost)}</td>
              <td className="py-2 px-2 border-t-2 border-slate-600 text-right"><Money v={totalProfit} /></td></tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}
