/** Lightweight screen-space drag tether. It never intercepts input. */
export class TetherOverlay {
  private svg: SVGSVGElement;
  private line: SVGLineElement;
  private host: HTMLElement;

  constructor(host: HTMLElement) {
    this.host = host;
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('aria-hidden', 'true');
    Object.assign(this.svg.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%',
      pointerEvents: 'none', zIndex: '30', display: 'none', overflow: 'visible',
    });
    this.line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    this.line.setAttribute('stroke', '#e8c86a');
    this.line.setAttribute('stroke-width', '3');
    this.line.setAttribute('stroke-linecap', 'round');
    this.line.setAttribute('stroke-dasharray', '7 7');
    this.svg.appendChild(this.line);
    host.appendChild(this.svg);
  }

  show(fromClientX: number, fromClientY: number, toClientX: number, toClientY: number): void {
    const r = this.host.getBoundingClientRect();
    this.line.setAttribute('x1', String(fromClientX - r.left));
    this.line.setAttribute('y1', String(fromClientY - r.top));
    this.update(toClientX, toClientY);
    this.svg.style.display = '';
  }

  update(clientX: number, clientY: number): void {
    const r = this.host.getBoundingClientRect();
    this.line.setAttribute('x2', String(clientX - r.left));
    this.line.setAttribute('y2', String(clientY - r.top));
  }

  hide(): void { this.svg.style.display = 'none'; }
  dispose(): void { this.svg.remove(); }
}
