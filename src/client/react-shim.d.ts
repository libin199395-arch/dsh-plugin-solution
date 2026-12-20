/**
 * 最小 React 类型声明（v0.29.0）。
 *
 * 为什么手工写：本机装不上 `@types/react`（npm 不通），而 `src/client` 里的组件
 * 又要通过 `npm run check:client` 做类型检查。没有这份声明时，**每个 import 'react'
 * 的文件都会报一条 TS2307**（新增一个客户端文件就多一条，违反"前端错误数不增加"的约定）。
 *
 * 刻意只声明本仓库用到的 API，且返回值给 `unknown` / 泛型原样返回：
 *  - 不引入 JSX 命名空间，也不写 `h()` 的 JSX 重载 —— 否则会重演
 *    "装 @types/react 后 h() 报 84 条重载不匹配"的老问题（见 README 已知基线）；
 *  - 不做运行时依赖，只是编译期 shim（`.d.ts` 不产出 JS）。
 *
 * 以后真的装上 `@types/react`，删掉本文件即可。
 */
declare module 'react' {
  export function createElement<P extends object>(
    type: (props: P) => unknown,
    props: P & { key?: string | number | null },
    ...children: unknown[]
  ): unknown
  export function createElement<P extends object>(
    type: (props?: P) => unknown,
    props?: (P & { key?: string | number | null }) | null,
    ...children: unknown[]
  ): unknown
  export function createElement<P extends object, S = unknown>(
    type: new (props: P) => Component<P, S>,
    props: {} extends P
      ? (P & { key?: string | number | null }) | null | undefined
      : P & { key?: string | number | null },
    ...children: unknown[]
  ): unknown
  export function createElement(
    type: () => unknown,
    props?: { key?: string | number | null } | null,
    ...children: unknown[]
  ): unknown
  export function createElement(
    type: string,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown

  export function useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void]
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
  export function useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
  export function useMemo<T>(factory: () => T, deps?: readonly unknown[]): T
  export function useRef<T>(initial: T): { current: T }
  export function memo<P extends object>(
    component: (props: P) => unknown,
    propsAreEqual?: (prevProps: Readonly<P>, nextProps: Readonly<P>) => boolean,
  ): (props: P) => unknown

  export class Component<P = unknown, S = unknown> {
    constructor(props: P)
    props: P
    state: S
    setState(next: Partial<S> | ((prev: S) => Partial<S>)): void
    render(): unknown
  }
}

declare module 'react-dom' {
  export function createPortal(children: unknown, container: Element | DocumentFragment, key?: string | null): unknown
}
