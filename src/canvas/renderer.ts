import { screen, type Camera, type Shape, type Size } from "./geometry";
import { capacity } from "./scene";

const vertex = `#version 300 es
layout(location=0) in vec4 box;
uniform vec2 viewport;
out vec2 local;
flat out vec2 size;
void main(){
 vec2 corner=vec2(gl_VertexID & 1,(gl_VertexID >> 1) & 1);
 size=box.zw;
 local=corner*size;
 vec2 screen=(box.xy+local)/viewport;
 gl_Position=vec4(screen*vec2(2,-2)+vec2(-1,1),0,1);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 local;
flat in vec2 size;
uniform bool dark;
out vec4 color;
void main(){
 vec3 edge=dark?vec3(.39,.75,.64):vec3(.17,.53,.45);
 vec3 face=dark?vec3(.15,.26,.24):vec3(.87,.95,.92);
 vec2 pad=min(local,size-local);
 bool detail=min(size.x,size.y)>=14.;
 if(detail){
   float d=length(max(vec2(4.)-pad,0.));
   if(d>4.) discard;
   color=vec4(d>3.||local.x<3.?edge:face,1.);
 }else color=vec4(edge,1.);
}`;

function batch(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const indices = gl.createBuffer();
  if (!program || !buffer || !indices) {
    gl.deleteBuffer(buffer);
    gl.deleteBuffer(indices);
    gl.deleteProgram(program);
    return;
  }
  function dispose() {
    gl.deleteBuffer(buffer);
    gl.deleteBuffer(indices);
    gl.deleteProgram(program);
  }
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) {
      dispose();
      return;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    dispose();
    return;
  }
  gl.useProgram(program);
  const size = gl.getUniformLocation(program, "viewport");
  const theme = gl.getUniformLocation(program, "dark");
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, capacity * 64, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  // Four vertices per box fit in 16-bit indices. Reuse the same two
  // triangles across frames and submit one draw for the whole scene.
  const elements = new Uint16Array(capacity * 6);
  for (let i = 0; i < capacity; i++) {
    const k = i * 4,
      j = i * 6;
    elements[j] = k;
    elements[j + 1] = k + 1;
    elements[j + 2] = k + 2;
    elements[j + 3] = k + 2;
    elements[j + 4] = k + 1;
    elements[j + 5] = k + 3;
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
  return {
    dispose,
    paint(data: Float32Array, count: number, s: Size, dark: boolean) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!count) return;
      gl.uniform2f(size, s.width, s.height);
      gl.uniform1i(theme, Number(dark));
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 16);
      gl.drawElements(gl.TRIANGLES, count * 6, gl.UNSIGNED_SHORT, 0);
    },
  };
}

export function backingSize(size: Size, ratio: number) {
  const factor = Math.min(
    ratio,
    4096 / Math.max(size.width, size.height),
    Math.sqrt(8_388_608 / (size.width * size.height)),
  );
  return {
    width: Math.max(1, Math.round(size.width * factor)),
    height: Math.max(1, Math.round(size.height * factor)),
  };
}

export function renderer(host: HTMLElement, redraw: () => void) {
  const gpu = document.createElement("canvas"),
    cpu = document.createElement("canvas");
  let boxes: Float32Array | undefined;
  let gl: WebGL2RenderingContext | null = null;
  let hardware: ReturnType<typeof batch>;
  let ctx: CanvasRenderingContext2D | null = null;
  let initialized = false;
  function useContext() {
    hardware = gl && !gl.isContextLost() ? batch(gl) : undefined;
    if (!hardware) ctx = cpu.getContext("2d");
    else {
      cpu.width = cpu.height = 1;
      ctx = null;
    }
    host.dataset.renderer = hardware ? "webgl2" : "2d";
    host.replaceChildren(hardware ? gpu : cpu);
    redraw();
  }
  function lost(e: Event) {
    e.preventDefault();
    hardware = undefined;
    ctx = cpu.getContext("2d");
    host.dataset.renderer = "2d";
    host.replaceChildren(cpu);
    redraw();
  }
  gpu.addEventListener("webglcontextlost", lost);
  gpu.addEventListener("webglcontextrestored", useContext);
  return {
    draw(shapes: Shape[], c: Camera, s: Size, dark: boolean) {
      // Empty boards use only the CSS grid. Don't allocate a GPU surface for them.
      if (!initialized) {
        if (!shapes.length) return;
        initialized = true;
        try {
          gl = gpu.getContext("webgl2", {
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
          });
        } catch {
          gl = null;
        }
        useContext();
      }
      const surface = hardware ? gpu : cpu;
      const pixels = backingSize(s, window.devicePixelRatio || 1);
      if (surface.width !== pixels.width) surface.width = pixels.width;
      if (surface.height !== pixels.height) surface.height = pixels.height;
      if (ctx) {
        ctx.setTransform(
          pixels.width / s.width,
          0,
          0,
          pixels.height / s.height,
          0,
          0,
        );
        ctx.clearRect(0, 0, s.width, s.height);
      }
      const edge = dark ? "#63bfa3" : "#2b8773";
      let count = 0;
      for (const p of shapes) {
        // Transform and clip in doubles before packing for the GPU.
        const pos = screen(c, s, p);
        const x = Math.max(-8, pos.x),
          y = Math.max(-8, pos.y);
        const w = Math.max(
          1,
          Math.min(s.width + 8, pos.x + p.width * c.zoom) - x,
        );
        const h = Math.max(
          1,
          Math.min(s.height + 8, pos.y + p.height * c.zoom) - y,
        );
        if (ctx) {
          ctx.fillStyle = edge;
          ctx.fillRect(x, y, w, h);
          if (Math.min(w, h) >= 14) {
            ctx.fillStyle = dark ? "#26423d" : "#def2eb";
            ctx.fillRect(x + 3, y + 1, w - 4, h - 2);
          }
        } else {
          boxes ??= new Float32Array(capacity * 16);
          for (let i = 0; i < 4; i++) {
            boxes[count++] = x;
            boxes[count++] = y;
            boxes[count++] = w;
            boxes[count++] = h;
          }
        }
      }
      if (boxes) hardware?.paint(boxes, count / 16, s, dark);
    },
    dispose() {
      gpu.removeEventListener("webglcontextlost", lost);
      gpu.removeEventListener("webglcontextrestored", useContext);
      hardware?.dispose();
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      gpu.width = cpu.width = 1;
      host.replaceChildren();
    },
  };
}
