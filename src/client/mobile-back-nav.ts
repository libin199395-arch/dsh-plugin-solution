/**
 * 移动端双通道手势返回 React 入口：
 *  - 完整重导出 mobile-back-core 的纯函数判定、白名单校验、LIFO 栈与全局滑屏监听；
 *  - 提供稳定的 useMobileBackHandler Hook（内部用 ref 持有最新回调，避免匿名函数变化反复 push/pop 历史栈）。
 */
import { useEffect, useRef } from 'react'
import { registerMobileBackHandler } from './mobile-back-core.js'

export {
  MOBILE_BACK_PRIORITY,
  SWIPE_BACK_AXIS_RATIO,
  SWIPE_BACK_EDGE_GUARD_PX,
  SWIPE_BACK_HINT_PX,
  SWIPE_BACK_MAX_MS,
  SWIPE_BACK_SLOW_TRIGGER_PX,
  SWIPE_BACK_TRIGGER_PX,
  evaluateSwipeBackGesture,
  getMobileBackStackDepth,
  installMobileSwipeBackGesture,
  pickTopBackIndex,
  registerMobileBackHandler,
  resetMobileBackNavForTest,
  shouldIgnoreSwipeTarget,
  triggerTopMobileBack,
  type MobileBackEntry,
  type SwipeBackGestureInput,
  type SwipeBackGestureResult,
} from './mobile-back-core.js'

export function useMobileBackHandler(
  active: boolean,
  onBack: () => void,
  label?: string,
  priority?: number,
): void {
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack

  useEffect(() => {
    if (!active) return
    return registerMobileBackHandler({
      label,
      priority,
      onBack: () => onBackRef.current(),
    })
  }, [active, label, priority])
}
