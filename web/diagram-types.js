// The Mermaid diagrams offered when inserting one. `art` is a 72 by 44 thumbnail, drawn from
// lines and boxes so that the picker opens without waiting for Mermaid.
const box = (x,y,w=18,h=11) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2.5"/>`
const line = d => `<path d="${d}"/>`
const fill = shape => shape.replace('/>',' class="fill"/>')

export const diagramTypes = [
  {id:'flowchart',name:'Flowchart',hint:'Boxes and arrows',match:/^(?:flowchart|graph)\b/,
    sample:'flowchart LR\n  Idea --> Draft --> Review --> Publish',
    art:fill(box(4,16))+box(27,16)+box(50,16)+line('M22 21.5h5M45 21.5h5')},
  {id:'sequence',name:'Sequence',hint:'Messages in order',match:/^sequenceDiagram\b/,
    sample:'sequenceDiagram\n  Alice->>Bob: Can you review this?\n  Bob-->>Alice: Looks good',
    art:fill(box(8,4))+box(46,4)+line('M17 15v25M55 15v25M17 23h38m-4-3 4 3-4 3M55 33H17m4-3-4 3 4 3')},
  {id:'mindmap',name:'Mindmap',hint:'Branching ideas',match:/^mindmap\b/,
    sample:'mindmap\n  root((Topic))\n    First idea\n      Detail\n    Second idea\n    Third idea',
    art:fill(box(25,16,22,12))+box(3,4,15,8)+box(3,32,15,8)+box(54,4,15,8)+box(54,32,15,8)+
      line('M25 20 18 8M25 24 18 36M47 20l7-12M47 24l7 12')},
  {id:'state',name:'State',hint:'Steps and changes',match:/^stateDiagram(?:-v2)?\b/,
    sample:'stateDiagram-v2\n  [*] --> Draft\n  Draft --> Review: submit\n  Review --> Draft: changes\n  Review --> [*]: approve',
    art:'<circle cx="7" cy="22" r="3.5" class="fill"/>'+box(17,16)+box(43,16)+line('M10.5 22H17M35 22h8M61 22h3')+
      '<circle cx="67" cy="22" r="3"/>'},
  {id:'class',name:'Class',hint:'Types and links',match:/^classDiagram(?:-v2)?\b/,
    sample:'classDiagram\n  Animal <|-- Dog\n  class Animal {\n    +String name\n    +speak()\n  }\n  class Dog {\n    +fetch()\n  }',
    art:box(5,8,24,28)+box(43,8,24,28)+line('M5 16h24M43 16h24M9 23h14M9 29h10M47 23h14M47 29h10M29 22h14')},
  {id:'er',name:'Database',hint:'Tables and links',match:/^erDiagram\b/,
    sample:'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    int id\n    string name\n  }\n  ORDER {\n    int id\n    date created\n  }',
    art:fill(box(5,8,24,8))+box(5,16,24,20)+fill(box(43,8,24,8))+box(43,16,24,20)+line('M5 26h24M43 26h24M29 22h14m-5 0 5-4m-5 4 5 4')},
  {id:'gantt',name:'Gantt',hint:'Tasks by date',match:/^gantt\b/,
    sample:'gantt\n  dateFormat YYYY-MM-DD\n  section Plan\n    Research :a1, 2026-01-05, 5d\n    Design   :a2, after a1, 4d\n  section Build\n    First version :a3, after a2, 7d',
    art:line('M6 4v36M24 4v36M42 4v36M60 4v36')+fill(box(6,8,22,7))+fill(box(24,19,20,7))+fill(box(40,30,24,7))},
  {id:'timeline',name:'Timeline',hint:'Events in order',match:/^timeline\b/,
    sample:'timeline\n  title Project history\n  2024 : Idea\n  2025 : Prototype\n  2026 : Release',
    art:line('M4 22h64M15 22v-7M36 22v7M57 22v-7')+box(6,5)+box(27,29)+box(48,5)+
      '<circle cx="15" cy="22" r="2.5" class="fill"/><circle cx="36" cy="22" r="2.5" class="fill"/><circle cx="57" cy="22" r="2.5" class="fill"/>'},
  {id:'kanban',name:'Kanban',hint:'Cards in columns',match:/^kanban\b/,
    sample:'kanban\n  todo[To do]\n    write[Write the outline]\n  doing[Doing]\n    draft[First draft]\n  done[Done]\n    plan[Agree the plan]',
    art:box(4,4,19,36)+box(26,4,19,36)+box(49,4,19,36)+fill(box(7,9,13,7))+fill(box(7,19,13,7))+fill(box(29,9,13,7))+fill(box(52,9,13,7))},
  {id:'pie',name:'Pie',hint:'Parts of a whole',match:/^pie\b/,
    sample:'pie title Where the week goes\n  "Writing" : 45\n  "Meetings" : 30\n  "Reading" : 25',
    art:'<circle cx="36" cy="22" r="17"/><path d="M36 22V5a17 17 0 0 1 14.7 25.5Z" class="fill"/>'+line('M36 22 21.3 30.5')},
  {id:'quadrant',name:'Quadrant',hint:'Two-way compare',match:/^quadrantChart\b/,
    sample:'quadrantChart\n  title Effort and value\n  x-axis Low effort --> High effort\n  y-axis Low value --> High value\n  First idea: [0.3, 0.8]\n  Second idea: [0.7, 0.4]',
    art:box(16,3,40,38)+line('M36 3v38M16 22h40')+'<circle cx="26" cy="12" r="2.5" class="fill"/><circle cx="47" cy="30" r="2.5" class="fill"/>'},
  {id:'git',name:'Git graph',hint:'Commits, branches',match:/^gitGraph\b/,
    sample:'gitGraph\n  commit\n  branch feature\n  commit\n  commit\n  checkout main\n  merge feature\n  commit',
    art:line('M6 14h60M18 14c0 10 4 17 12 17h10c8 0 12-7 12-17')+
      '<circle cx="10" cy="14" r="3" class="fill"/><circle cx="29" cy="31" r="3"/><circle cx="42" cy="31" r="3"/><circle cx="54" cy="14" r="3" class="fill"/>'},
]

export const typeById = id => diagramTypes.find(type => type.id === id)

// The type named on the first line, after any front matter, settings and comments.
export function diagramType(source) {
  const text = source.replace(/^\s*---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/,'')
    .replace(/^(?:\s*%%\{[\s\S]*?\}%%|\s*%%[^\n]*(?:\n|$))*/,'').trim()
  return diagramTypes.find(type => type.match.test(text))
}

// Nothing of one's own is lost by replacing an empty diagram or an untouched example.
export const isUntouched = source => !source.trim() || diagramTypes.some(type => type.sample === source.trim())

// Types to offer for what is typed after a slash.
export function matchTypes(query) {
  if (query.length < 2) return []
  return diagramTypes.filter(({id,name}) => [id,...name.toLowerCase().split(' '),'diagram']
    .some(word => word.startsWith(query)))
}
