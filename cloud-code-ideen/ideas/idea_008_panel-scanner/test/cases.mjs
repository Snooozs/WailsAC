// Shared by the rule tests and the browser oracle: the same snippets must satisfy both.
export const ICONS = `import { Trash2, Loader2, Pencil } from "lucide-react";\n`

export const A1_FLAGGED = [
  `<Button><Trash2 /></Button>`,
  `<Button variant="ghost" size="icon-sm" onClick={go}><Trash2 className="size-4" /></Button>`,
  `<button type="button"><Pencil /></button>`,
  `<Button>{pending ? <Loader2 /> : <Trash2 />}</Button>`,
  `<Button><><Trash2 /><Pencil /></></Button>`,
  `<AlertDialogTrigger render={<Button size="icon-sm" />}><Trash2 /></AlertDialogTrigger>`,
  `<DropdownMenuTrigger render={<Button variant="outline" />}>\n<Pencil className="size-4" />\n</DropdownMenuTrigger>`,
  `<Button><Trash2 /><Pencil /></Button>`,
  `<Button aria-label=""><Trash2 /></Button>`,
]

export const A1_NAMED = [
  `<Button aria-label="Delete"><Trash2 /></Button>`,
  `<Button title="Delete"><Trash2 /></Button>`,
  `<Button><Trash2 /> Delete</Button>`,
  `<Button><Trash2 /><span className="sr-only">Delete</span></Button>`,
  `<Button>{label}</Button>`,
  `<Button><Spinner /></Button>`,
  `<Button><Trash2 />{count}</Button>`,
  `<Button>{pending ? "Saving" : <Trash2 />}</Button>`,
  `<AlertDialogTrigger aria-label="Delete" render={<Button />}><Trash2 /></AlertDialogTrigger>`,
  `<AlertDialogTrigger render={<Button aria-label="Delete" />}><Trash2 /></AlertDialogTrigger>`,
  `<AlertDialogTrigger render={<Button title="Delete" />}><Trash2 /></AlertDialogTrigger>`,
  `<Button aria-label="">Go</Button>`,
]

/** Cases whose outcome the scanner decides by "I cannot know", which no static page can reproduce. */
export const A1_UNKNOWABLE = [
  `<Button {...props}><Trash2 /></Button>`,
  `<AlertDialogTrigger render={<Button {...rest} />}><Trash2 /></AlertDialogTrigger>`,
]

export const A2_FLAGGED = [
  `<><Label>Name</Label><Input id="n" /></>`,
  `<><label className="x">Name</label><input id="n" /></>`,
  `<><Label htmlFor="other">Name</Label><Input id="n" /></>`,
]
export const A2_FINE = [
  `<><Label htmlFor="n">Name</Label><Input id="n" /></>`,
  `<><label for="n">Name</label><Input id="n" /></>`,
  `<Label>Name <Input /></Label>`,
  `<Label><span><Checkbox /></span> Name</Label>`,
]

export const A3_FLAGGED = [
  `<TableRow onClick={open}><TableCell>x</TableCell></TableRow>`,
  `<div onClick={open}>x</div>`,
  `<div role="button" onClick={open}>x</div>`,
  `<div role="button" tabIndex={0} onClick={open}>x</div>`,
  `<div tabIndex={0} onClick={open}>x</div>`,
  `<div onClick={open} onKeyDown={key}>x</div>`,
]
export const A3_FINE = [
  `<div role="button" tabIndex={0} onClick={open} onKeyDown={key}>x</div>`,
  `<button onClick={open}>x</button>`,
  `<Button onClick={open}>x</Button>`,
]
