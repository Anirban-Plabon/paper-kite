// Read the GDSII stream records needed for a visual preview. Coordinates are
// kept in database units until the viewer formats a measurement.
const polygon = 8, path = 9, ref = 10, array = 11, label = 12, node = 21, box = 45
const elements = new Set([polygon,path,ref,array,label,node,box])
const invalid = () => {throw Error('Incomplete or invalid GDSII stream.')}

function real8(data,start) {
  // GDS uses a base-16 exponent and a 56-bit fraction, not IEEE doubles.
  const sign = data.getUint8(start)
  let fraction = 0
  for (let i=1;i<=7;i++) fraction = fraction*256+data.getUint8(start+i)
  return (sign & 128 ? -1 : 1)*fraction*16**((sign & 127)-64-14)
}

export function parseGDS(bytes) {
  const data = new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  const cells = new Map(), used = new Set()
  const decoder = new TextDecoder()
  let name = '', unit, cell, item, count = 0, inLibrary = false
  for (let offset=0;offset+4<=data.byteLength;) {
    const size = data.getUint16(offset), type = data.getUint8(offset+2), start = offset+4
    if (size < 4 || size%2 || offset+size > data.byteLength) invalid()
    if (!offset && (type !== 0 || size !== 6 || data.getUint8(3) !== 2)) invalid()
    offset += size
    const string = () => decoder.decode(bytes.subarray(start,offset)).replace(/\0+$/,'')
    if (type === 1) inLibrary = true
    if (type === 2) name = string()
    if (type === 3) {
      if (size !== 20) invalid()
      unit = real8(data,start+8)
      if (!(unit > 0)) invalid()
    }
    if (type === 4) {
      if (!inLibrary || !unit || cell || item) invalid()
      const roots = [...cells.keys()].filter(key => !used.has(key))
      return {name,unit,cells,roots}
    }
    if (type === 5) {
      if (!inLibrary || cell || cells.size >= 50000) invalid()
      cell = {name:'',items:[]}
    }
    if (type === 6) {
      if (!cell || cell.name) invalid()
      cell.name = string()
      if (!cell.name || cells.has(cell.name)) invalid()
      cells.set(cell.name,cell)
    }
    if (type === 7) {
      if (!cell?.name || item) invalid()
      cell = null
    }
    if (elements.has(type)) {
      if (item || !cell?.name) invalid()
      if (++count > 350000) throw Error('This layout exceeds the preview limit of 350,000 elements.')
      item = {type,layer:0,datatype:0}
    }
    if (!item) continue
    switch (type) {
      case 13: case 14: case 22: case 26: case 33: case 46: {
        if (size !== 6) invalid()
        const key = {13:'layer',14:'datatype',22:'datatype',26:'flags',33:'cap',46:'datatype'}[type]
        item[key] = data.getUint16(start)
        break
      }
      case 15: case 48: case 49:
        if (size !== 8) invalid()
        item[type === 15 ? 'width' : type === 48 ? 'begin' : 'end'] = data.getInt32(start)
        break
      case 16: {
        if (size < 12 || (size-4)%8) invalid()
        const xy = new Int32Array((size-4)/4)
        for (let i=0;i<xy.length;i++) xy[i] = data.getInt32(start+i*4)
        item.xy = xy
        break
      }
      case 18:
        item.name = string()
        used.add(item.name)
        break
      case 19:
        if (size !== 8) invalid()
        item.cols = data.getUint16(start)
        item.rows = data.getUint16(start+2)
        break
      case 25:
        item.text = string()
        break
      case 27: case 28:
        if (size !== 12) invalid()
        item[type === 27 ? 'mag' : 'angle'] = real8(data,start)
        break
      case 17: {
        const length = item.xy?.length
        if (!length || ((item.type === polygon || item.type === box) && length < 8) ||
            (item.type === path && length < 4) || (item.type === array && (length !== 6 || !item.rows || !item.cols)) ||
            ((item.type === ref || item.type === array) && !item.name)) invalid()
        if (item.type !== node) cell.items.push(item)
        item = null
      }
    }
  }
  invalid()
}

function transform(parent,item,x,y) {
  const flags = item.flags || 0
  const angle = (flags & 2 ? 0 : parent.angle)+(parent.flip ? -1 : 1)*(item.angle || 0)*Math.PI/180
  const scale = (flags & 4 ? 1 : parent.scale)*(item.mag ?? 1)
  const flip = parent.flip !== !!(flags & 0x8000)
  return {
    x:parent.x+parent.c*x-parent.s*y,y:parent.y+parent.s*x+parent.c*y,
    scale,angle,flip,c:Math.cos(angle)*scale,s:Math.sin(angle)*scale,
  }
}

function extend(xy,i,j,length) {
  const dx = xy[i]-xy[j], dy = xy[i+1]-xy[j+1]
  const distance = Math.hypot(dx,dy)
  if (length && distance) {
    xy[i] += length*dx/distance
    xy[i+1] += length*dy/distance
  }
}

// Bound traversal as well as geometry. A tiny stream can contain a cyclic
// reference or an array of billions of empty cells.
export function layoutScene(library,root) {
  const active = new Set(), warnings = new Set(), layers = new Map(), shapes = []
  let remaining = 200000, vertices = 1000000
  let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity
  const limit = () => {
    remaining = 0
    warnings.add('Preview limit reached')
  }
  function visit(name,matrix) {
    if (--remaining <= 0) return limit()
    if (active.size >= 64 || active.has(name)) {
      warnings.add('Skipped cyclic or deeply nested cells')
      return
    }
    const cell = library.cells.get(name)
    if (!cell) {
      warnings.add('Missing referenced cells')
      return
    }
    if (!Number.isFinite(matrix.scale) || matrix.scale <= 0 || matrix.scale > 1e12) invalid()
    active.add(name)
    for (const item of cell.items) {
      if (--remaining <= 0) return limit()
      const {type,xy} = item
      if (type === ref || type === array) {
        const cols = type === ref ? 1 : item.cols, rows = type === ref ? 1 : item.rows
        // AREF endpoints already include the array rotation and reflection.
        const dx = cols === 1 ? 0 : (xy[2]-xy[0])/cols, dy = cols === 1 ? 0 : (xy[3]-xy[1])/cols
        const rx = rows === 1 ? 0 : (xy[4]-xy[0])/rows, ry = rows === 1 ? 0 : (xy[5]-xy[1])/rows
        for (let r=0;r<rows && remaining>0;r++) for (let c=0;c<cols && remaining>0;c++) {
          const x = xy[0]+dx*c+rx*r, y = xy[1]+dy*c+ry*r
          visit(item.name,transform(matrix,item,x,matrix.flip ? -y : y))
        }
        continue
      }
      vertices -= xy.length/2
      if (vertices < 0) return limit()
      const key = item.layer+'/'+item.datatype
      layers.set(key,(layers.get(key) || 0)+1)
      const points = new Float64Array(xy.length)
      const width = item.width < 0 ? -item.width : (item.width || 0)*matrix.scale
      for (let i=0;i<xy.length;i+=2) {
        const x = xy[i], y = matrix.flip ? -xy[i+1] : xy[i+1]
        points[i] = matrix.x+matrix.c*x-matrix.s*y
        points[i+1] = matrix.y+matrix.s*x+matrix.c*y
      }
      if (type === path && item.cap === 4) {
        extend(points,0,2,item.begin*matrix.scale)
        extend(points,points.length-2,points.length-4,item.end*matrix.scale)
      }
      const radius = type === path ? width/2 : 0
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (let i=0;i<points.length;i+=2) {
        x0 = Math.min(x0,points[i]-radius)
        x1 = Math.max(x1,points[i]+radius)
        y0 = Math.min(y0,points[i+1]-radius)
        y1 = Math.max(y1,points[i+1]+radius)
      }
      left = Math.min(left,x0)
      right = Math.max(right,x1)
      bottom = Math.min(bottom,y0)
      top = Math.max(top,y1)
      const kind = type === path ? 'path' : type === label ? 'label' : 'polygon'
      shapes.push({kind,key,points,width,cap:item.cap,text:item.text,x0,y0,x1,y1})
    }
    active.delete(name)
  }
  if (root) visit(root,{x:0,y:0,c:1,s:0,angle:0,scale:1,flip:false})
  if (!shapes.length) left = right = top = bottom = 0
  return {shapes,layers,left,bottom,right,top,warnings:[...warnings]}
}
