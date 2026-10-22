import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HOOKS, findings, report, rules, scan, ts } from './load.mjs'
import { A1_FLAGGED, A1_NAMED, A1_UNKNOWABLE, A2_FINE, A2_FLAGGED, A3_FINE, A3_FLAGGED, ICONS as SHARED_ICONS } from './cases.mjs'

const ICONS = `import { Trash2, Loader2, Pencil } from "lucide-react";\nimport { Button } from "@/components/ui/button";\nimport { Label } from "@/components/ui/label";\n`

test('A1: an icon-only button without a name is reported, in every shape the Panel uses', () => {
  const cases = [
    `<Button><Trash2 /></Button>`,
    `<Button variant="ghost" size="icon-sm" onClick={go}><Trash2 className="size-4" /></Button>`,
    `<button type="button"><Pencil /></button>`,
    `<Button>{pending ? <Loader2 /> : <Trash2 />}</Button>`,
    `<Button><><Trash2 /><Pencil /></></Button>`,
    `<AlertDialogTrigger render={<Button size="icon-sm" />}><Trash2 /></AlertDialogTrigger>`,
    `<DropdownMenuTrigger render={<Button variant="outline" />}>\n<Pencil className="size-4" />\n</DropdownMenuTrigger>`,
    `<Button><Trash2 /><Pencil /></Button>`,
  ]
  for (const c of cases) assert.equal(rules(`${ICONS}export const A = () => (${c});`, 'A1').length, 1, c)
})

test('A1: a name from an attribute, text, sr-only text or unknown content is not reported', () => {
  const cases = [
    `<Button aria-label="Delete"><Trash2 /></Button>`,
    `<Button title="Delete"><Trash2 /></Button>`,
    `<Button aria-labelledby="x"><Trash2 /></Button>`,
    `<Button><Trash2 /> Delete</Button>`,
    `<Button><Trash2 /><span className="sr-only">Delete</span></Button>`,
    `<Button>{label}</Button>`,
    `<Button><Spinner /></Button>`,
    `<Button><Trash2 />{count}</Button>`,
    `<Button>{pending ? "Saving" : <Trash2 />}</Button>`,
    `<Button {...props}><Trash2 /></Button>`,
    `<AlertDialogTrigger aria-label="Delete" render={<Button />}><Trash2 /></AlertDialogTrigger>`,
    `<AlertDialogTrigger render={<Button aria-label="Delete" />}><Trash2 /></AlertDialogTrigger>`,
    `<AlertDialogTrigger render={<Button title="Delete" />}><Trash2 /></AlertDialogTrigger>`,
    `<AlertDialogTrigger render={<Button {...rest} />}><Trash2 /></AlertDialogTrigger>`,
    `<Button aria-label="">Go</Button>`,
    `<Button aria-label=""><Trash2 /> x</Button>`,
    `<div><Trash2 /></div>`,
    `<Link render={<a />}><Trash2 /></Link>`,
  ]
  for (const c of cases) assert.equal(rules(`${ICONS}export const A = () => (${c});`, 'A1').length, 0, c)
  assert.equal(rules(`${ICONS}export const A = () => (<Button aria-label=""><Trash2 /></Button>);`, 'A1').length, 1, 'an empty aria-label names nothing')
})

test('A1: any branch of a conditional that may carry text names the button; both branches icons do not', () => {
  const wrap = (c) => `${ICONS}export const A = () => (${c});`
  assert.equal(rules(wrap('<Button>{pending ? <Trash2 /> : "Delete"}</Button>'), 'A1').length, 0)
  assert.equal(rules(wrap('<Button>{pending ? "Saving" : <Trash2 />}</Button>'), 'A1').length, 0)
  assert.equal(rules(wrap('<Button>{ok && "Go"}</Button>'), 'A1').length, 0)
  assert.equal(rules(wrap('<Button>{pending ? <Trash2 /> : <Pencil />}</Button>'), 'A1').length, 1)
  assert.equal(rules(wrap('<Button>{pending && <Trash2 />}</Button>'), 'A1').length, 1)
})

test('A1: an icon is an icon only when it comes from lucide-react', () => {
  assert.equal(rules(`import { Trash2 } from "./my-icons";\nexport const A = () => (<Button><Trash2 /></Button>);`, 'A1').length, 0)
  assert.equal(rules(`import { Trash2 as Bin } from "lucide-react";\nexport const A = () => (<Button><Bin /></Button>);`, 'A1').length, 1, 'renamed imports are followed')
  assert.equal(rules(`export const A = () => (<Button><svg /></Button>);`, 'A1').length, 1, 'a plain svg is an icon too')
})

test('A2: a label with no htmlFor that wraps no control labels nothing', () => {
  assert.equal(rules(`${ICONS}export const A = () => (<Label>Name</Label>);`, 'A2').length, 1)
  assert.equal(rules(`${ICONS}export const A = () => (<label className="x">Name</label>);`, 'A2').length, 1)
  assert.equal(rules(`${ICONS}export const A = () => (<><Label htmlFor="n">Name</Label><Input id="m" /></>);`, 'A2').length, 1, 'htmlFor with no element of that id in the file')
  assert.match(rules(`${ICONS}export const A = () => (<Label htmlFor="n">Name</Label>);`, 'A2')[0].message, /no element in this file has/)
  for (const c of [
    `<><Label htmlFor="n">Name</Label><Input id="n" /></>`,
    `<><label for="n">Name</label><Input id="n" /></>`,
    `<><Label htmlFor="n">Name</Label><Input id={computed} /></>`,
    `<><Label htmlFor="n">Name</Label><Field {...props} /></>`,
    `<><Label htmlFor={dynamicTarget}>Name</Label></>`,
    `<Label>Name <Input /></Label>`,
    `<Label><span><Checkbox /></span> Name</Label>`,
    `<Label>Pick <Select /></Label>`,
    `<Label {...props} />`,
  ]) assert.equal(rules(`${ICONS}export const A = () => (${c});`, 'A2').length, 0, c)
})

test('A3: a click handler on a non-interactive element needs both tabIndex and a key handler', () => {
  const flagged = [
    `<TableRow onClick={open}><TableCell /></TableRow>`,
    `<div onClick={open} />`,
    `<div role="button" onClick={open} />`,
    `<div role="button" tabIndex={0} onClick={open} />`,
    `<div tabIndex={0} onClick={open} />`,
    `<div onClick={open} onKeyDown={key} />`,
    `<li onClick={() => { go(); stop.stopPropagation() }} />`,
  ]
  for (const c of flagged) assert.equal(rules(`export const A = () => (${c});`, 'A3').length, 1, c)
  const fine = [
    `<div role="button" tabIndex={0} onClick={open} onKeyDown={key} />`,
    `<button onClick={open} />`,
    `<Button onClick={open} />`,
    `<TableCell onClick={(e) => e.stopPropagation()} />`,
    `<TableCell onClick={(e) => { e.stopPropagation() }} />`,
    `<li role="option" onClick={pick} />`,
    `<div role="group" onClick={focusInput} />`,
    `<div onClick={(e) => { if (e.target === e.currentTarget) close() }} />`,
    `<div onClick={(e) => { if (e.currentTarget === e.target && !busy) close() }} />`,
    `<div {...props} onClick={open} />`,
    `<div />`,
  ]
  for (const c of fine) assert.equal(rules(`export const A = () => (${c});`, 'A3').length, 0, c)
})

test('Q1: a query result shown without isError/error is reported; every way of looking at the error state counts', () => {
  const h = (body) => `import { useThing, useOther, useDelete } from "@/lib/queries";\nexport default function Page() {\n${body}\n  return null;\n}`
  const flagged = [
    `const { data, isLoading } = useThing(1);`,
    `const { data } = useThing(1);`,
    `const q = useThing(1); const x = q.data;`,
    `const { data: rows } = useThing(1); const { data: other, isError } = useOther(2);`,
  ]
  assert.equal(rules(h(flagged[0]), 'Q1').length, 1)
  assert.equal(rules(h(flagged[1]), 'Q1').length, 1)
  assert.equal(rules(h(flagged[2]), 'Q1').length, 1)
  assert.equal(rules(h(flagged[3]), 'Q1').length, 1, 'only the query without an error read is reported')
  assert.match(rules(h(flagged[3]), 'Q1')[0].message, /^useThing /)
  const fine = [
    `const { data, isError } = useThing(1);`,
    `const { data, error } = useThing(1);`,
    `const { data, isError: failed } = useThing(1);`,
    `const { data, status } = useThing(1);`,
    `const { isLoadingError } = useThing(1);`,
    `const q = useThing(1); if (q.isError) return null;`,
    `const q = useThing(1); const e = q.error;`,
    `const q = useThing(1); return <Child query={q} />;`,
    `const q = useThing(1); render(q);`,
    `const del = useDelete(); del.mutate(1);`,
    `useThing(1);`,
  ]
  for (const c of fine) assert.equal(rules(h(c), 'Q1').length, 0, c)
})

test('Q1: a hook imported under another name is followed; an unknown hook is not a query; nested functions are separate components', () => {
  assert.equal(rules(`import { useThing as useRows } from "@/lib/queries";\nexport const P = () => { const { data } = useRows(); return null };`, 'Q1').length, 1)
  assert.equal(rules(`import { useSomething } from "@/lib/queries";\nexport const P = () => { const { data } = useSomething(); return null };`, 'Q1').length, 0)
  const nested = `import { useThing } from "@/lib/queries";
export const P = () => {
  const { data, isError } = useThing(1);
  const Inner = () => { const { data: d2 } = useThing(2); return null };
  return null;
};`
  const hits = rules(nested, 'Q1')
  assert.equal(hits.length, 1, 'the outer component reads isError; the inner one does not')
  assert.match(hits[0].message, /in Inner without/)
})

test('T1: a success toast right after an un-awaited mutate in the same block is reported', () => {
  const body = (b) => `import { toast } from "sonner";\nexport const A = () => (<Button onClick={() => { ${b} }} />);`
  assert.equal(rules(body('del.mutate(id); toast.success("gone");'), 'T1').length, 1)
  assert.equal(rules(body('del.mutateAsync(id); toast.success("gone");'), 'T1').length, 1)
  assert.equal(rules(body('del.mutate(id); onOpenChange(false); toast.success("gone");'), 'T1').length, 1, 'other statements in between')
  for (const ok of [
    'del.mutate(id, { onSuccess: () => toast.success("gone") });',
    'await del.mutateAsync(id); toast.success("gone");',
    'toast.success("start"); del.mutate(id);',
    'del.mutate(id); toast.error("no");',
    'del.mutate(id); notify.success("x");',
    'del.mutate(id, { onSuccess: () => { toast.success("gone") } });',
    'if (a) { del.mutate(id); } toast.success("x");',
  ]) assert.equal(rules(body(ok), 'T1').length, 0, ok)
  assert.equal(rules(body('del.mutate(a); toast.success("one"); del.mutate(b); toast.success("two");'), 'T1').length, 2)
  assert.equal(rules(body('del.mutate(a); toast.success("one"); toast.success("two");'), 'T1').length, 1, 'one mutate explains one toast')
})

test('findings carry file, line, a message and a short code excerpt, sorted by line', () => {
  const code = `import { Trash2 } from "lucide-react";\nexport const A = () => (\n  <div>\n    <Button><Trash2 /></Button>\n    <Label>Name</Label>\n  </div>\n);`
  const f = findings(code)
  assert.deepEqual(f.map((x) => [x.rule, x.line, x.file]), [['A1', 4, 'x.tsx'], ['A2', 5, 'x.tsx']])
  assert.match(f[0].detail, /^<Button><Trash2 \/><\/Button>/)
})

test('classifyHooks: a hook is a query when it reaches useQuery, also through another hook; useMutation hooks are separate', () => {
  const files = {
    'lib/queries.ts': `export function useA() { return useQuery({}) }
export const useB = (id) => useInfiniteQuery({ id })
export function useC() { const live = useLive(); return useA() }
export function useD() { const qc = useQueryClient(); return useMutation({}) }
export function useE() { return 1 }
function useHidden() { return useQuery({}) }
export const notAHook = () => useQuery({})`,
  }
  const kinds = scan.classifyHooks(ts, files)
  assert.deepEqual([...kinds.query].sort(), ['useA', 'useB', 'useC', 'useHidden'])
  assert.deepEqual([...kinds.mutation], ['useD'])
})

test('scanTree: hooks come from lib/ and hooks/, rules run on app/ and components/ only', () => {
  const files = {
    'lib/queries.ts': 'export function useThing() { return useQuery({}) }',
    'app/page.tsx': 'import { useThing } from "@/lib/queries";\nexport default function P() { const { data } = useThing(); return null }',
    'components/c.tsx': 'import { Trash2 } from "lucide-react";\nexport const C = () => (<Button><Trash2 /></Button>);',
    'lib/x.tsx': 'import { Trash2 } from "lucide-react";\nexport const C = () => (<Button><Trash2 /></Button>);',
    'app/ignored.ts': 'export const x = 1',
  }
  const r = report.scanTree(ts, files)
  assert.deepEqual(r.findings.map((f) => `${f.rule} ${f.file}`).sort(), ['A1 components/c.tsx', 'Q1 app/page.tsx'])
  assert.equal(r.files, 2)
  assert.deepEqual(report.countsByRuleAndFile(r.findings), { 'A1 components/c.tsx': 1, 'Q1 app/page.tsx': 1 })
})

test('the shared case lists give the outcomes the browser oracle will be asked to confirm', () => {
  const wrap = (c) => `${SHARED_ICONS}export const A = () => (${c});`
  for (const c of A1_FLAGGED) assert.equal(rules(wrap(c), 'A1').length, 1, c)
  for (const c of [...A1_NAMED, ...A1_UNKNOWABLE]) assert.equal(rules(wrap(c), 'A1').length, 0, c)
  for (const c of A2_FLAGGED) assert.equal(rules(wrap(c), 'A2').length, 1, c)
  for (const c of A2_FINE) assert.equal(rules(wrap(c), 'A2').length, 0, c)
  for (const c of A3_FLAGGED) assert.equal(rules(wrap(c), 'A3').length, 1, c)
  for (const c of A3_FINE) assert.equal(rules(wrap(c), 'A3').length, 0, c)
})
