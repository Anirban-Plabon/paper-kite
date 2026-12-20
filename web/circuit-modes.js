// Light, line-oriented highlighting for text decks. No evaluation, includes or
// model loading. SKILL and netlist dialects share strings, numbers and comments.
const terms = list => new Set(list.toLowerCase().split(/\s+/))
const skill = terms('procedure lambda let prog for foreach while if then else when unless cond case caseq return '+
  'defun defmacro defvar defstruct defclass setq set callFunc apply load require inScheme inSkill quote '+
  'and or not nil t list cons car cdr cadr append mapcar exists forall member assoc error warn printf sprintf '+
  'simulator design resultsDir modelFile analysis save run selectResult openResults plot desVar temp outputs')
const spice = terms('simulator lang spectre spice include ahdl_include library endlibrary section endsection '+
  'parameters param model subckt ends inline global save saveOptions options ic nodeset initial_step alter '+
  'dc op ac tran noise pnoise pss pac stb xf sp montecarlo statistics process mismatch sweep assert '+
  'export alias info checklimit measure print plot probe end vsource isource resistor capacitor inductor '+
  'vccs vcvs cccs ccvs diode bjt nmos pmos pulse pwl sin exp laplace')
const rules = terms('layout source system path primary precision resolution layer layers map connect disconnect '+
  'drc lvs erc rulecheck results database summary report maximum cell include variable text port '+
  'external internal ext int enclosure enclose enc width space spacing length area density inside outside '+
  'interact touch overlap abut intersect cut expand grow shrink size extent rectangle copy edge polygon '+
  'and or not xor by with of net device offgrid input output source report check flat deep')
const layout = terms('version dividerchar busbitchars units database microns end design diearea row tracks gcells '+
  'technology history layer type routing direction horizontal vertical pitch width spacing via viarule '+
  'macro class site symmetry pin use port rect polygon path obs origin size by components nets net specialnets '+
  'blockages pins vias component placed routed fixed cover new signal power ground input output inout')
const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[A-Za-zµΩ]*/
const quoted = /^"(?:[^"\\]|\\.)*"?/
const expression = /^'(?:[^'\\]|\\.)*'?/

export function circuitMode(id) {
  const isSkill = id === 'skill' || id === 'tech'
  const isSpice = id === 'spice' || id === 'spectre'
  const words = isSkill ? skill : isSpice ? spice : id === 'rules' ? rules : layout
  return {
    name:id,
    startState:() => ({comment:false}),
    languageData:{commentTokens:{line:isSkill ? ';' : id === 'spice' ? '*' : id === 'layout' ? '#' : '//'}},
    token(stream,state) {
      if (stream.eatSpace()) return null
      if (state.comment || stream.match('/*')) {
        state.comment = !stream.skipTo('*/')
        if (state.comment) stream.skipToEnd()
        else stream.pos += 2
        return 'comment'
      }
      const first = stream.column() === stream.indentation()
      const c = stream.peek()
      if (stream.match('//') || (isSkill && c === ';') ||
          (isSpice && ((first && c === '*') || c === ';' || (id === 'spice' && c === '$'))) ||
          (!isSkill && !isSpice && (c === '#' || (id === 'rules' && c === '@')))) {
        stream.skipToEnd()
        return 'comment'
      }
      if (stream.match(quoted) || (isSpice && stream.match(expression))) return 'string'
      if (stream.match(number)) return 'number'
      if (isSpice && stream.match(/^\.[A-Za-z_]\w*/)) return 'keyword'
      if (isSkill && stream.match(/^['?][\w-]+/)) return 'propertyName'
      const word = stream.match(/^[A-Za-z_$][\w$!?]*/)
      if (word) {
        if (words.has(word[0].toLowerCase())) return 'keyword'
        if (stream.match(/^\s*=/,false)) return 'propertyName'
        if ((isSpice && first) || stream.peek() === '(') return 'typeName'
      } else stream.next()
      return null
    },
  }
}

// Keep the Verilog parser's handling of strings, literals and comments.
const analog = terms('analog discipline enddiscipline potential flow nature endnature access electrical '+
  'branch ground transition cross idt ddt laplace_nd analysis initial_step final_step abstol units from exclude')
export function analogMode(verilog) {
  return {...verilog,name:'veriloga',token(stream,state) {
    const token = verilog.token(stream,state)
    return token === 'variable' && analog.has(stream.current()) ? 'keyword' : token
  }}
}

// The legacy mode treats double quotes outside parentheses as comments.
export function tclMode(tcl) {
  return {...tcl,token(stream,state) {
    if (stream.match(quoted)) return 'string'
    const token = tcl.token(stream,state)
    if (token === 'builtin') return 'propertyName'
    if (token === 'comment' && /^[+*/=<>&|!%?-]+$/.test(stream.current())) return 'operator'
    return token
  }}
}
