import { Children, cloneElement, isValidElement, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { staggerStep } from '../../lib/motion';

/** The entrance, in one component rather than thirty copies of four classes.
 *
 *  Two things this gets right that a CSS animation on mount does not:
 *
 *  1. It fires when the screen is entered, not when the component mounts. A dashboard that
 *     mounts behind a loading state would otherwise run its entrance against an empty
 *     screen and be finished by the time the data arrived.
 *  2. It waits for content. `when` is the caller's answer to "is there anything to show
 *     yet"; while it is false the container stays hidden and unobserved, so the entrance
 *     starts on the frame the rows exist.
 *
 *  The children stagger in DOM order by min(40ms, 400ms / count), and the container leads
 *  the first card by 20ms. prefers-reduced-motion turns all of it off in the stylesheet.
 */
export function Reveal({ children, when = true, className = '' }: {
  children: ReactNode;
  when?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [entered, setEntered] = useState(false);
  const items = Children.toArray(children);
  const step = staggerStep(items.length);

  useEffect(() => {
    if (!when) { setEntered(false); return; }
    const el = ref.current;
    if (!el) return;
    // The step is measured from the children that actually rendered, not from Children.toArray
    // of what was passed in: at the router the only child is the page component, so counting the
    // props gave a step of 0 and every child of every page landed on the same delay.
    // Walk down through single-child wrappers to the first level that has more than one child.
    // Two descents, the same ceiling the stylesheet's ladder has, so the step and the ladder
    // always describe the same set of elements.
    let node: Element = el;
    for (let depth = 0; depth < 2; depth++) {
      if (node.children.length !== 1 || node.children[0].children.length === 0) break;
      node = node.children[0];
    }
    el.style.setProperty('--m-step', `${staggerStep(node.children.length)}ms`);
    if (typeof IntersectionObserver === 'undefined') { setEntered(true); return; }
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setEntered(true); io.disconnect(); }
    // 15% of the element has to be on screen before it shows - except when the element is taller
    // than the viewport, where 15% can never be on screen at once. The sales table at 390 is
    // 11,669px tall and 218 rows deep, so 15% of it was 1,750px and the observer never fired:
    // data-shown stayed 0, the wrapper stayed at opacity 0, and the screen was blank. A sliver is
    // all a tall element can ever give, so that is the threshold for one.
    }, { threshold: el.offsetHeight > window.innerHeight ? 0 : 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, [when]);

  return (
    <div
      ref={ref}
      className={`reveal ${className}`.trim()}
      data-shown={when && entered ? '1' : '0'}
      style={{ '--m-step': `${step}ms` } as CSSProperties}
    >
      {items.map((child, i) => isValidElement(child)
        ? cloneElement(child as ReactElement<{ style?: CSSProperties }>, {
            style: { ...((child.props as { style?: CSSProperties }).style ?? {}), '--i': i } as CSSProperties,
          })
        : child)}
    </div>
  );
}
