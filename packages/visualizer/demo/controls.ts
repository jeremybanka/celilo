// Tiny DOM helpers for the demo pages: the left-panel control builders, plus
// the canvas-context lookup they all need. No framework.

/** `getContext('2d')` is nullable by spec; on these pages it never is. Say so once. */
export function ctx2d(
  canvas: HTMLCanvasElement,
  options?: CanvasRenderingContext2DSettings,
): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', options);
  if (!ctx) throw new Error('canvas 2d context unavailable');
  return ctx;
}

export interface Slider {
  el: HTMLDivElement;
  get(): number;
  set(v: number): void;
}

export function slider(
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  fmt: (v: number) => string = (v) => String(v),
): Slider {
  const el = document.createElement('div');
  el.className = 'ctl';
  const lab = document.createElement('label');
  const name = document.createElement('span');
  name.textContent = label;
  const val = document.createElement('span');
  val.className = 'val';
  lab.append(name, val);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const sync = () => {
    val.textContent = fmt(Number(input.value));
  };
  input.addEventListener('input', sync);
  sync();
  el.append(lab, input);
  return {
    el,
    get: () => Number(input.value),
    set: (v) => {
      input.value = String(v);
      sync();
    },
  };
}

export interface Toggle {
  el: HTMLDivElement;
  get(): boolean;
  onChange(handler: () => void): void;
}

export function toggle(label: string, value: boolean): Toggle {
  const el = document.createElement('div');
  el.className = 'ctl';
  const lab = document.createElement('label');
  lab.style.cursor = 'pointer';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = value;
  input.style.accentColor = 'var(--trace)';
  const name = document.createElement('span');
  name.textContent = label;
  lab.append(name, input);
  el.append(lab);
  return {
    el,
    get: () => input.checked,
    onChange: (handler) => input.addEventListener('change', handler),
  };
}

export interface TextInput {
  el: HTMLDivElement;
  get(): string;
}

export function textInput(label: string, value: string): TextInput {
  const el = document.createElement('div');
  el.className = 'ctl';
  const lab = document.createElement('label');
  const name = document.createElement('span');
  name.textContent = label;
  lab.append(name);
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value;
  input.style.width = '100%';
  input.style.background = 'var(--field-bg)';
  input.style.color = 'var(--ink)';
  input.style.border = '1px solid var(--field-border)';
  input.style.padding = '4px';
  el.append(lab, input);
  return { el, get: () => input.value };
}

export interface ColorInput {
  el: HTMLDivElement;
  get(): string;
  set(v: string): void;
  onChange(handler: () => void): void;
}

export function colorInput(label: string, value: string): ColorInput {
  const el = document.createElement('div');
  el.className = 'ctl';
  const lab = document.createElement('label');
  const name = document.createElement('span');
  name.textContent = label;
  const input = document.createElement('input');
  input.type = 'color';
  input.value = value;
  input.style.width = '44px';
  input.style.height = '20px';
  input.style.border = '1px solid #14323a';
  input.style.background = 'transparent';
  input.style.cursor = 'pointer';
  lab.append(name, input);
  el.append(lab);
  return {
    el,
    get: () => input.value,
    set: (v) => {
      input.value = v;
    },
    onChange: (handler) => input.addEventListener('input', handler),
  };
}

export interface Select<T extends string> {
  el: HTMLDivElement;
  get(): T;
  onChange(handler: () => void): void;
}

export function select<T extends string>(label: string, options: T[], value: T): Select<T> {
  const el = document.createElement('div');
  el.className = 'ctl';
  const lab = document.createElement('label');
  const name = document.createElement('span');
  name.textContent = label;
  lab.append(name);
  const sel = document.createElement('select');
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o;
    opt.textContent = o;
    if (o === value) opt.selected = true;
    sel.append(opt);
  }
  el.append(lab, sel);
  return {
    el,
    get: () => sel.value as T,
    onChange: (handler) => sel.addEventListener('change', handler),
  };
}
