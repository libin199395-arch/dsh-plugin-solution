/**
 * 纯前端多比例（16:9 / 16:10 / 4:3）幻灯片高保真渲染器（与 pptxgen.ts 共用 PPT_ASPECT_SPECS 与 PPT_THEMES）。
 *
 * 覆盖：
 *  - 5 类页面：cover（封面）/ toc（自动目录）/ section（章节过渡）/ content（核心内容）/ ending（致谢结束）；
 *  - 14 种版式：11 种原生矢量图示（cards / kpi / process / layers / pillars / hub-spoke / chart-bar / compare / matrix / timeline / table）
 *    + 3 种图文/拓扑大图（visual-right / visual-left / visual-full）；
 *  - 0 Token 表单变量实时替换（interpolatePptVars）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import {
  cleanPptMetaLine,
  computeAutoSlideFontScale,
  computeBarChartEntries,
  computePptStageFontSizes,
  getPptTheme,
  interpolatePptVars,
  partitionHubSpokeItems,
  partitionPillarItems,
  resolvePptAspectSpec,
  resolveTocEntries,
  type PptContentLogoAlign,
  type PptDeck,
  type PptSlide,
  type PptSlideItem,
  type PptThemeSpec,
} from '../pptschema.js'

export interface PptCanvasProps {
  deck: PptDeck
  slide: PptSlide
  slideIndex: number
  totalSlides: number
  formVars: Readonly<Record<string, string>>
  /** 可选已解析主题对象（含自定义主题配色与 logoUrl） */
  themeSpec?: PptThemeSpec
  /** 将项目相对图件路径转为可预览 URL（如 /deliverable/ppt/asset?dialog=...&rel=...） */
  resolveImageUrl?: (rel: string) => string
  compact?: boolean
  /** 非 compact 预览态检测到内容区溢出时通知父级 */
  onOverflowChange?: (overflow: boolean) => void
}

/** 96 DPI 基准舞台相对 72pt 逻辑坐标的精确换算比（固定 7.5in 高度：720 / 540 = 4 / 3，1pt = 1.333px，绝不随比例宽度改变） */
const PPT_DPI_RATIO = 720 / 540

function scPx(basePt: number, scale: number, minPt = 8.5): string {
  const px = Math.max(minPt * PPT_DPI_RATIO, basePt * PPT_DPI_RATIO * scale)
  return String(Math.round(px * 10) / 10) + 'px'
}

function scPx96(basePx: number, scale: number, minPx = 10.5): string {
  return String(Math.max(minPx, Math.round(basePx * scale * 10) / 10)) + 'px'
}

function scPad(basePt: number, scale: number, minPt = 3): number {
  const factor = scale < 1 ? (0.35 + scale * 0.65) : Math.min(1.15, 1 + (scale - 1) * 0.35)
  return Math.max(Math.round(minPt * PPT_DPI_RATIO), Math.round(basePt * PPT_DPI_RATIO * factor))
}

function resolveText(raw: string | undefined, vars: Readonly<Record<string, string>>): string {
  if (raw == null || raw === '') return ''
  return interpolatePptVars(raw, vars, { keepUnresolved: false })
}

function renderCoverSlide(
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  compact: boolean,
  logoUrl = '',
): unknown {
  const title = resolveText(slide.title, vars) || '项目汇报材料'
  const subtitle = resolveText(slide.subtitle, vars)
  const metaLine = cleanPptMetaLine(resolveText(slide.metaLine, vars))
  const coverAccent = theme.coverAccent ?? theme.accent

  if (theme.coverStyle === 'light') {
    return h('div', {
      style: {
        position: 'relative',
        width: '100%',
        height: '100%',
        background: theme.coverBg,
        color: theme.coverText,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: compact ? '7% 8% 5%' : '6.5% 10% 5%',
        boxSizing: 'border-box',
        overflow: 'hidden',
      },
    },
      // 顶部主色细条 + 底部极细呼应装饰线（纯净白底居中商务构图）
      h('div', { style: { position: 'absolute', left: 0, right: 0, top: 0, height: compact ? '3px' : '7px', background: coverAccent } }),
      h('div', { style: { position: 'absolute', left: 0, right: 0, bottom: 0, height: compact ? '2px' : '4px', background: coverAccent } }),
      h('div', {
        style: {
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          minHeight: 0,
        },
      },
        logoUrl !== ''
          ? h('img', {
            src: logoUrl,
            alt: theme.name + ' 封面 Logo',
            style: {
              maxHeight: compact ? '20px' : '96px',
              maxWidth: '48%',
              width: 'auto',
              height: 'auto',
              objectFit: 'contain',
              display: 'block',
              flexShrink: 0,
              marginBottom: compact ? '6px' : '28px',
            },
          })
          : null,
        h('div', {
          style: {
            fontSize: compact
              ? (title.length > 20 ? '13.5px' : '15px')
              : (title.length > 26 ? '36px' : (title.length > 16 ? '42px' : '48px')),
            fontWeight: 700,
            lineHeight: 1.28,
            maxWidth: '90%',
            letterSpacing: '0.015em',
            color: theme.coverText,
            textWrap: 'balance',
          },
        }, title),
        h('div', {
          style: {
            width: compact ? '26px' : '88px',
            height: compact ? '2px' : '4px',
            borderRadius: '2px',
            background: coverAccent,
            margin: compact ? '6px 0' : '24px 0 18px',
          },
        }),
        subtitle !== ''
          ? h('div', {
            style: {
              fontSize: compact ? '10px' : '22px',
              color: theme.coverMuted,
              lineHeight: 1.5,
              maxWidth: '82%',
              textWrap: 'balance',
            },
          }, subtitle)
          : null,
      ),
      metaLine !== ''
        ? h('div', {
          style: {
            width: '100%',
            paddingTop: compact ? '6px' : '18px',
            borderTop: '1px solid ' + theme.cardBorder,
            fontSize: compact ? '8.5px' : '17px',
            color: theme.coverMuted,
            letterSpacing: '0.03em',
          },
        }, metaLine)
        : null,
    )
  }

  return h('div', {
    style: {
      position: 'relative',
      width: '100%',
      height: '100%',
      background: theme.coverBg,
      color: theme.coverText,
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      padding: compact ? '8% 9%' : '7% 8% 6% 9%',
      boxSizing: 'border-box',
      overflow: 'hidden',
    },
  },
    // 左侧克制竖向色条
    h('div', {
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        bottom: 0,
        width: '1.6%',
        background: coverAccent,
      },
    }),
    // 右上角极简几何线框装饰（纯矢量 SVG，无位图依赖）
    h('svg', {
      viewBox: '0 0 240 160',
      style: {
        position: 'absolute',
        right: '3%',
        top: '5%',
        width: '26%',
        height: 'auto',
        opacity: 0.14,
        pointerEvents: 'none',
      },
    },
      h('rect', { x: 40, y: 12, width: 180, height: 110, rx: 8, fill: 'none', stroke: '#ffffff', strokeWidth: 2 }),
      h('rect', { x: 10, y: 38, width: 150, height: 100, rx: 8, fill: 'none', stroke: coverAccent, strokeWidth: 2 }),
    ),
    logoUrl !== ''
      ? h('img', {
        src: logoUrl,
        alt: theme.name + ' Logo',
        style: {
          maxHeight: compact ? '16px' : '72px',
          maxWidth: '34%',
          width: 'auto',
          height: 'auto',
          objectFit: 'contain',
          alignSelf: 'flex-start',
          marginBottom: compact ? '5px' : '22px',
        },
      })
      : null,
    h('div', {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '10px',
        marginBottom: compact ? '8px' : '22px',
      },
    },
      h('span', {
        style: {
          display: 'inline-block',
          width: compact ? '18px' : '42px',
          height: '4px',
          background: coverAccent,
          borderRadius: '2px',
        },
      }),
      h('span', {
        style: {
          fontSize: compact ? '9px' : '15px',
          letterSpacing: '0.14em',
          textTransform: 'uppercase',
          color: theme.coverMuted,
          fontWeight: 600,
        },
      }, 'PRESENTATION'),
    ),
    h('div', {
      style: {
        fontSize: compact
          ? (title.length > 20 ? '13.5px' : '15px')
          : (title.length > 26 ? '35px' : (title.length > 16 ? '40px' : '46px')),
        fontWeight: 700,
        lineHeight: 1.28,
        maxWidth: compact ? '92%' : '94%',
        letterSpacing: '0.01em',
        textWrap: 'balance',
      },
    }, title),
    subtitle !== ''
      ? h('div', {
        style: {
          marginTop: compact ? '6px' : '18px',
          fontSize: compact ? '10px' : '22px',
          color: theme.coverMuted,
          lineHeight: 1.5,
          maxWidth: '86%',
          textWrap: 'balance',
        },
      }, subtitle)
      : null,
    metaLine !== ''
      ? h('div', {
        style: {
          marginTop: 'auto',
          paddingTop: compact ? '10px' : '28px',
          borderTop: '1px solid rgba(255,255,255,0.18)',
          fontSize: compact ? '9px' : '17.5px',
          color: theme.coverMuted,
          letterSpacing: '0.03em',
        },
      }, metaLine)
      : null,
  )
}

function renderTocSlide(
  deck: PptDeck,
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  compact: boolean,
  scale = 1,
  contentLogoUrl = '',
  contentLogoAlign: PptContentLogoAlign = 'right',
): unknown {
  const entries = resolveTocEntries(deck, slide)
  const isLight = theme.coverStyle === 'light'
  const title = resolveText(slide.title, vars) || (isLight ? '目录' : '汇报目录')
  const subtitle = resolveText(slide.subtitle, vars) || 'CONTENTS'
  const cols = entries.length <= 3 ? 1 : 2
  const rows = Math.max(1, Math.ceil(entries.length / cols))
  const autoDensity = rows >= 6 ? 0.80 : (rows >= 5 ? 0.86 : (rows >= 4 ? 0.93 : 1))
  const effScale = Math.min(1.3, Math.max(0.65, autoDensity * scale))
  const isCustomEmpty = slide.tocMode === 'custom' && entries.length === 0
  const cardPadV = rows >= 6 ? 6 : (rows >= 5 ? 8 : (rows >= 4 ? 10 : 14))
  const cardPadH = rows >= 5 ? 16 : 22
  const gridGap = rows >= 6 ? 10 : (rows >= 5 ? 12 : (rows >= 4 ? 15 : 18))
  const badgePx = rows >= 6 ? 34 : (rows >= 5 ? 38 : (rows >= 4 ? 44 : 50))
  const titleBase = rows >= 6 ? 13 : (rows >= 5 ? 13.5 : (rows >= 4 ? 14.5 : 15.5))
  const subBase = rows >= 5 ? 10.5 : 11.5
  const tocLogoImg = contentLogoUrl !== ''
    ? h('img', {
      src: contentLogoUrl,
      alt: theme.name + ' 角标 Logo',
      style: {
        height: compact ? '10px' : '28px',
        maxWidth: compact ? '48px' : '150px',
        width: 'auto',
        objectFit: 'contain',
        display: 'block',
        flexShrink: 0,
      },
    })
    : null

  return h('div', {
    style: {
      width: '100%',
      height: '100%',
      background: theme.canvasBg,
      color: theme.textMain,
      display: 'flex',
      flexDirection: 'column',
      padding: compact ? '6% 6%' : (rows >= 5 ? '3.8% 5.2% 3.5%' : '4.8% 5.5% 4.5%'),
      boxSizing: 'border-box',
      borderTop: (compact ? '4px' : '6px') + ' solid ' + (theme.topBar ?? theme.primary),
      overflow: 'hidden',
    },
  },
    h('div', {
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '16px',
        marginBottom: compact ? '8px' : (rows >= 5 ? '16px' : '26px'),
        flexShrink: 0,
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: compact ? '6px' : '14px', minWidth: 0 } },
        tocLogoImg != null && contentLogoAlign === 'left'
          ? [
            h('span', { key: 'logo', style: { display: 'inline-flex', alignItems: 'center' } }, tocLogoImg),
            h('span', { key: 'sep', style: { width: '1px', height: compact ? '10px' : '22px', background: theme.cardBorder, flexShrink: 0 } }),
          ]
          : null,
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: compact ? '6px' : '14px', minWidth: 0 } },
          h('div', {
            style: {
              fontSize: compact ? '13px' : scPx96(34, 0.25 + 0.75 * scale, 20),
              fontWeight: 700,
              color: isLight ? theme.textMain : theme.primary,
              letterSpacing: '0.02em',
            },
          }, title),
          h('div', {
            style: {
              fontSize: compact ? '8px' : '15px',
              letterSpacing: '0.16em',
              color: isLight ? theme.primary : theme.accent,
              fontWeight: 700,
            },
          }, subtitle),
        ),
      ),
      tocLogoImg != null && contentLogoAlign === 'right' ? tocLogoImg : null,
    ),
    entries.length === 0
      ? h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: theme.textMuted, fontSize: compact ? '11px' : '17px' } },
        isCustomEmpty ? '当前自定义目录为空，请在右侧「目录配置」添加目录项' : '暂无汇报章节，添加内容页后将自动汇总目录')
      : h('div', {
        style: {
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: cols === 1 ? '1fr' : 'repeat(2, minmax(0, 1fr))',
          gap: compact ? '5px' : (String(gridGap) + 'px'),
          alignContent: 'center',
          overflow: 'hidden',
        },
      },
        ...entries.map((entry) => {
          const subText = (entry.detail != null && entry.detail.trim() !== '')
            ? entry.detail.trim()
            : (entry.slideCount > 0 ? String(entry.slideCount) + ' 页核心内容' : '')
          return h('div', {
            key: entry.firstSlideId,
            style: {
              background: theme.cardBg,
              border: '1px solid ' + theme.cardBorder,
              borderLeft: '4px solid ' + (isLight ? theme.primary : theme.accent),
              borderRadius: '8px',
              boxShadow: isLight && !compact ? '0 2px 10px rgba(15, 23, 42, 0.05)' : undefined,
              padding: compact ? '5px 7px' : `${scPad(cardPadV, effScale, 4)}px ${cardPadH}px`,
              display: 'flex',
              alignItems: 'center',
              gap: compact ? '7px' : (rows >= 5 ? '12px' : '16px'),
              minWidth: 0,
              overflow: 'hidden',
            },
          },
            h('div', {
              style: {
                width: compact ? '18px' : (String(badgePx) + 'px'),
                height: compact ? '18px' : (String(badgePx) + 'px'),
                borderRadius: '8px',
                background: theme.accentSoft,
                color: theme.primary,
                fontWeight: 800,
                fontSize: compact ? '10px' : scPx(isLight ? (rows >= 5 ? 14 : 18) : (rows >= 5 ? 12.5 : 14), effScale, 10),
                fontVariantNumeric: 'tabular-nums',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
            }, String(entry.index).padStart(2, '0')),
            h('div', { style: { minWidth: 0, flex: 1 } },
              h('div', {
                style: {
                  fontSize: compact ? '9.5px' : scPx(titleBase, effScale, 10),
                  fontWeight: 600,
                  color: theme.textMain,
                  lineHeight: 1.28,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                },
              }, entry.title),
              subText !== ''
                ? h('div', {
                  style: {
                    fontSize: compact ? '7.5px' : scPx(subBase, effScale, 8.8),
                    color: theme.textMuted,
                    marginTop: rows >= 5 ? '1px' : '3px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  },
                }, subText)
                : null,
            ),
          )
        }),
      ),
  )
}

function renderSectionSlide(
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  sectionNum: number,
  compact: boolean,
  contentLogoUrl = '',
  contentLogoAlign: PptContentLogoAlign = 'right',
): unknown {
  const title = resolveText(slide.title, vars) || '章节标题'
  const subtitle = resolveText(slide.subtitle, vars)
  const coverAccent = theme.coverAccent ?? theme.accent
  const cornerLogo = contentLogoUrl !== ''
    ? h('img', {
      src: contentLogoUrl,
      alt: theme.name + ' 角标 Logo',
      style: {
        position: 'absolute',
        top: compact ? '10px' : '28px',
        ...(contentLogoAlign === 'left'
          ? { left: compact ? '12px' : '48px' }
          : { right: compact ? '12px' : '48px' }),
        height: compact ? '10px' : '28px',
        maxWidth: compact ? '48px' : '150px',
        width: 'auto',
        objectFit: 'contain',
        display: 'block',
      },
    })
    : null

  if (theme.coverStyle === 'light') {
    return h('div', {
      style: {
        position: 'relative',
        width: '100%',
        height: '100%',
        background: theme.coverBg,
        color: theme.coverText,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: compact ? '8% 9%' : '8% 10%',
        boxSizing: 'border-box',
        borderTop: (compact ? '3px' : '6px') + ' solid ' + coverAccent,
        borderBottom: (compact ? '2px' : '4px') + ' solid ' + coverAccent,
        overflow: 'hidden',
      },
    },
      cornerLogo,
      h('div', {
        style: {
          fontSize: compact ? '20px' : '74px',
          fontWeight: 800,
          color: theme.primary,
          lineHeight: 1,
          letterSpacing: '0.03em',
          fontVariantNumeric: 'tabular-nums',
        },
      }, String(sectionNum).padStart(2, '0')),
      h('div', {
        style: {
          marginTop: compact ? '6px' : '20px',
          fontSize: compact ? '15px' : '44px',
          fontWeight: 700,
          lineHeight: 1.3,
          color: theme.coverText,
          maxWidth: '84%',
          textWrap: 'balance',
        },
      }, title),
      h('div', {
        style: {
          margin: compact ? '6px 0' : '22px 0 16px',
          width: compact ? '30px' : '84px',
          height: compact ? '2.5px' : '4px',
          borderRadius: '2px',
          background: coverAccent,
        },
      }),
      subtitle !== ''
        ? h('div', {
          style: {
            fontSize: compact ? '10px' : '20px',
            color: theme.coverMuted,
            maxWidth: '72%',
            lineHeight: 1.5,
            textWrap: 'balance',
          },
        }, subtitle)
        : null,
    )
  }
  return h('div', {
    style: {
      position: 'relative',
      width: '100%',
      height: '100%',
      background: theme.coverBg,
      color: theme.coverText,
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      padding: compact ? '8% 9%' : '8% 10%',
      boxSizing: 'border-box',
      overflow: 'hidden',
    },
  },
    cornerLogo,
    h('div', {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: compact ? '24px' : '58px',
        height: compact ? '24px' : '58px',
        borderRadius: '12px',
        background: coverAccent,
        color: '#ffffff',
        fontWeight: 700,
        fontSize: compact ? '11px' : '24px',
        marginBottom: compact ? '8px' : '22px',
      },
    }, String(sectionNum).padStart(2, '0')),
    h('div', {
      style: {
        fontSize: compact ? '15px' : '42px',
        fontWeight: 700,
        lineHeight: 1.3,
      },
    }, title),
    subtitle !== ''
      ? h('div', {
        style: {
          marginTop: compact ? '5px' : '16px',
          fontSize: compact ? '10px' : '20px',
          color: theme.coverMuted,
          maxWidth: '76%',
          lineHeight: 1.5,
        },
      }, subtitle)
      : null,
    h('div', {
      style: {
        marginTop: compact ? '10px' : '28px',
        width: compact ? '36px' : '96px',
        height: '5px',
        borderRadius: '3px',
        background: coverAccent,
      },
    }),
  )
}

function renderEndingSlide(
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  compact: boolean,
  logoUrl = '',
): unknown {
  const isLight = theme.coverStyle === 'light'
  const title = resolveText(slide.title, vars) || (isLight ? '感谢聆听！' : '感谢聆听 · 敬请指正')
  const subtitle = resolveText(slide.subtitle, vars)
  const metaLine = cleanPptMetaLine(resolveText(slide.metaLine, vars))
  const coverAccent = theme.coverAccent ?? theme.accent
  const endingLogoEl = logoUrl !== ''
    ? h('img', {
      src: logoUrl,
      alt: theme.name + ' 末页 Logo',
      style: {
        maxHeight: compact ? '18px' : '86px',
        maxWidth: '42%',
        width: 'auto',
        height: 'auto',
        objectFit: 'contain',
        display: 'block',
        flexShrink: 0,
        ...(isLight
          ? { marginTop: compact ? '8px' : '34px' }
          : { marginBottom: compact ? '6px' : '26px' }),
      },
    })
    : null

  return h('div', {
    style: {
      position: 'relative',
      width: '100%',
      height: '100%',
      background: theme.coverBg,
      color: theme.coverText,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      textAlign: 'center',
      padding: '8%',
      boxSizing: 'border-box',
      borderTop: isLight ? ((compact ? '3px' : '6px') + ' solid ' + coverAccent) : undefined,
      borderBottom: isLight ? ((compact ? '2px' : '4px') + ' solid ' + coverAccent) : undefined,
      overflow: 'hidden',
    },
  },
    !isLight ? endingLogoEl : null,
    h('div', {
      style: {
        fontSize: compact ? '16px' : (isLight ? '48px' : '46px'),
        fontWeight: 700,
        letterSpacing: '0.05em',
        color: theme.coverText,
      },
    }, title),
    h('div', {
      style: {
        width: compact ? '30px' : '84px',
        height: '4px',
        background: coverAccent,
        borderRadius: '2px',
        margin: compact ? '8px 0' : '22px 0',
      },
    }),
    subtitle !== ''
      ? h('div', { style: { fontSize: compact ? '10px' : '20px', color: theme.coverMuted } }, subtitle)
      : null,
    metaLine !== ''
      ? h('div', { style: { marginTop: compact ? '4px' : '12px', fontSize: compact ? '8px' : '17px', color: theme.coverMuted, opacity: 0.9 } }, metaLine)
      : null,
    isLight ? endingLogoEl : null,
  )
}

function renderBullets(bullets: readonly string[] | undefined, theme: PptThemeSpec, compact: boolean, scale = 1): unknown {
  if (!Array.isArray(bullets) || bullets.length === 0) return null
  const bulletGap = compact ? '2px' : (String(scPad(5, scale, 2)) + 'px')
  const lineH = scale < 0.88 ? 1.34 : (scale < 0.96 ? 1.4 : 1.45)
  return h('ul', {
    style: {
      margin: compact ? '4px 0 0' : (String(scPad(6, scale, 2)) + 'px 0 0'),
      padding: 0,
      listStyle: 'none',
      display: 'flex',
      flexDirection: 'column',
      gap: bulletGap,
    },
  },
    ...bullets.map((b, i) => h('li', {
      key: String(i),
      style: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '6px',
        fontSize: compact ? '8.5px' : scPx(12, scale, 8.8),
        color: theme.textSub,
        lineHeight: lineH,
      },
    },
      h('span', {
        style: {
          width: compact ? '5px' : '7px',
          height: compact ? '5px' : '7px',
          borderRadius: '50%',
          background: theme.accent,
          marginTop: compact ? '4px' : (scale < 0.85 ? '6px' : '8px'),
          flexShrink: 0,
        },
      }),
      h('span', { style: { minWidth: 0, wordBreak: 'break-word' } }, b),
    )),
  )
}

function renderVisualStage(
  slide: PptSlide,
  theme: PptThemeSpec,
  compact: boolean,
  resolveImageUrl?: (rel: string) => string,
  fallbackCaption?: string,
): unknown {
  const rel = slide.image?.rel?.trim() ?? ''
  const src = rel !== '' && resolveImageUrl != null ? resolveImageUrl(rel) : ''
  const caption = (slide.image?.caption ?? '').trim() || (fallbackCaption ?? '').trim()
  return h('div', {
    style: {
      flex: 1,
      minWidth: 0,
      minHeight: 0,
      display: 'flex',
      flexDirection: 'column',
      gap: compact ? '3px' : '6px',
    },
  },
    h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        background: theme.cardBg,
        border: src !== '' ? ('1px solid ' + theme.cardBorder) : ('1.5px dashed ' + theme.accentBorder),
        borderRadius: '8px',
        padding: compact ? '4px' : '10px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      },
    },
      src !== ''
        ? h('img', {
          src,
          alt: caption || rel,
          style: {
            maxWidth: '100%',
            maxHeight: '100%',
            width: 'auto',
            height: 'auto',
            objectFit: 'contain',
            display: 'block',
          },
        })
        : h('div', {
          style: {
            textAlign: 'center',
            color: theme.textMuted,
            fontSize: compact ? '8.5px' : '12.5px',
            lineHeight: 1.5,
            padding: '8px',
          },
        },
          h('div', { style: { fontWeight: 600, color: theme.primary, marginBottom: '4px' } }, '图文/拓扑大图区'),
          h('div', null, '请在右侧选择项目已有 SVG/图片，或上传本地图件'),
        ),
    ),
    caption !== ''
      ? h('div', {
        style: {
          textAlign: 'center',
          fontSize: compact ? '8px' : '11px',
          color: theme.textMuted,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
      }, caption)
      : null,
  )
}

function renderVisualPoints(items: readonly PptSlideItem[], theme: PptThemeSpec, compact: boolean, scale: number): unknown {
  const list = items.slice(0, 4)
  if (list.length === 0) {
    return h('div', {
      style: {
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: theme.cardBg,
        border: '1px solid ' + theme.cardBorder,
        borderRadius: '8px',
        color: theme.textMuted,
        fontSize: compact ? '8.5px' : scPx(12, scale, 9),
        padding: '10px',
        textAlign: 'center',
      },
    }, '可在右侧添加 3–4 条精简解读要点')
  }
  const padV = scPad(10, scale, 5)
  const padH = scPad(12, scale, 7)
  const gapPx = scPad(9, scale, 4)
  const lineH = scale < 0.88 ? 1.34 : 1.42
  return h('div', {
    style: {
      flex: 1,
      minHeight: 0,
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'center',
      gap: compact ? '4px' : (String(gapPx) + 'px'),
    },
  },
    ...list.map((it, idx) => h('div', {
      key: String(idx),
      'data-ppt-card': '1',
      style: {
        flex: 1,
        minHeight: 0,
        background: theme.cardBg,
        border: '1px solid ' + theme.cardBorder,
        borderLeft: '3.5px solid ' + (idx === 0 ? theme.primary : theme.accent),
        borderRadius: '7px',
        padding: compact ? '5px 7px' : `${padV}px ${padH}px`,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-start',
        overflow: 'hidden',
      },
    },
      h('div', { style: { margin: 'auto 0', display: 'flex', flexDirection: 'column', gap: compact ? '2px' : (String(scPad(4, scale, 2)) + 'px'), minWidth: 0 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
          h('span', {
            style: {
              fontSize: compact ? '8px' : scPx(10.5, scale, 8.5),
              fontWeight: 700,
              color: theme.accent,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          }, it.metric || String(idx + 1).padStart(2, '0')),
          h('span', {
            style: {
              fontSize: compact ? '9px' : scPx(12.5, scale, 9.2),
              fontWeight: 700,
              color: theme.textMain,
              minWidth: 0,
              lineHeight: 1.3,
            },
          }, it.title),
        ),
        it.detail
          ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11, scale, 8.5), color: theme.textSub, lineHeight: lineH } }, it.detail)
          : null,
        renderBullets(it.bullets, theme, compact, scale),
      ),
    )),
  )
}

function renderContentBody(
  slide: PptSlide,
  theme: PptThemeSpec,
  compact: boolean,
  scale: number,
  resolveImageUrl?: (rel: string) => string,
): unknown {
  const layout = slide.layout ?? 'cards'
  const items: PptSlideItem[] = Array.isArray(slide.items) ? slide.items : []
  const bodyLineH = scale < 0.88 ? 1.34 : (scale < 0.96 ? 1.4 : 1.46)

  if (layout === 'visual-full') {
    const fallbackCap = items[0]?.detail || items[0]?.title || ''
    return renderVisualStage(slide, theme, compact, resolveImageUrl, fallbackCap)
  }

  if (layout === 'visual-right' || layout === 'visual-left') {
    const textCol = h('div', { style: { width: '36%', flexShrink: 0, minHeight: 0, display: 'flex', flexDirection: 'column' } },
      renderVisualPoints(items, theme, compact, scale),
    )
    const imgCol = renderVisualStage(slide, theme, compact, resolveImageUrl)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        alignItems: 'stretch',
        gap: compact ? '6px' : (String(scPad(14, scale, 8)) + 'px'),
      },
    },
      layout === 'visual-right' ? textCol : imgCol,
      layout === 'visual-right' ? imgCol : textCol,
    )
  }

  if (layout === 'table') {
    const table = slide.table
    if (table == null || table.headers.length === 0) {
      return h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: theme.textMuted, fontSize: '13px' } },
        '暂无表格数据，可在右侧添加行列或点击「AI 生成本页」')
    }
    const cellPadV = scPad(8, scale, 4)
    const cellPadH = scPad(12, scale, 6)
    return h('div', { 'data-ppt-card': '1', style: { flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: 'center' } },
      h('table', {
        style: {
          width: '100%',
          borderCollapse: 'collapse',
          background: theme.cardBg,
          borderRadius: '8px',
          overflow: 'hidden',
          border: '1px solid ' + theme.cardBorder,
          fontSize: compact ? '8.5px' : scPx(12.5, scale, 9),
        },
      },
        h('thead', null,
          h('tr', { style: { background: theme.tableHeaderBg, color: '#ffffff' } },
            ...table.headers.map((hd, idx) => h('th', {
              key: String(idx),
              style: {
                padding: compact ? '4px 6px' : `${scPad(9, scale, 5)}px ${cellPadH}px`,
                textAlign: 'left',
                fontWeight: 600,
                borderRight: idx < table.headers.length - 1 ? '1px solid rgba(255,255,255,0.16)' : undefined,
              },
            }, hd)),
          ),
        ),
        h('tbody', null,
          ...table.rows.map((row, rIdx) => h('tr', {
            key: String(rIdx),
            style: { background: rIdx % 2 === 1 ? theme.tableStripeBg : theme.cardBg },
          },
            ...table.headers.map((_, cIdx) => h('td', {
              key: String(cIdx),
              style: {
                padding: compact ? '4px 6px' : `${cellPadV}px ${cellPadH}px`,
                color: cIdx === 0 ? theme.textMain : theme.textSub,
                fontWeight: cIdx === 0 ? 600 : 400,
                borderTop: '1px solid ' + theme.cardBorder,
                borderRight: cIdx < table.headers.length - 1 ? '1px solid ' + theme.cardBorder : undefined,
                lineHeight: 1.38,
              },
            }, row[cIdx] ?? '')),
          )),
        ),
      ),
    )
  }

  if (items.length === 0) {
    return h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: theme.textMuted, fontSize: '13px' } },
      '暂无内容要点，请绑定来源章节并点击「AI 生成本页」或手动添加要点')
  }

  if (layout === 'pillars') {
    const { top, pillars, base } = partitionPillarItems(items)
    const colList = pillars.length > 0 ? pillars : items.slice(0, 3)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '4px' : (String(scPad(9, scale, 4)) + 'px'),
      },
    },
      top != null
        ? h('div', {
          style: {
            background: theme.primary,
            color: '#ffffff',
            borderRadius: '8px',
            padding: compact ? '4px 8px' : `${scPad(9, scale, 5)}px ${scPad(14, scale, 8)}px`,
            textAlign: 'center',
            flexShrink: 0,
          },
        },
          h('div', { style: { fontSize: compact ? '9.5px' : scPx(14, scale, 10), fontWeight: 700 } }, top.title),
          top.detail
            ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11, scale, 8.5), color: theme.coverMuted, marginTop: '2px' } }, top.detail)
            : null,
        )
        : null,
      h('div', {
        style: {
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: `repeat(${colList.length}, minmax(0, 1fr))`,
          gap: compact ? '5px' : (String(scPad(10, scale, 5)) + 'px'),
        },
      },
        ...colList.map((it, idx) => h('div', {
          key: String(idx),
          'data-ppt-card': '1',
          style: {
            minHeight: 0,
            background: theme.cardBg,
            border: '1px solid ' + theme.cardBorder,
            borderTop: '3.5px solid ' + theme.accent,
            borderRadius: '8px',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          },
        },
          h('div', {
            style: {
              background: theme.accentSoft,
              borderBottom: '1px solid ' + theme.accentBorder,
              padding: compact ? '4px 6px' : `${scPad(7, scale, 4)}px ${scPad(10, scale, 6)}px`,
              fontSize: compact ? '9px' : scPx(12.5, scale, 9.2),
              fontWeight: 700,
              color: theme.primary,
              textAlign: 'center',
              flexShrink: 0,
            },
          }, it.title),
          h('div', {
            'data-ppt-card': '1',
            style: {
              flex: 1,
              minHeight: 0,
              padding: compact ? '4px 6px' : `${scPad(9, scale, 5)}px ${scPad(11, scale, 6)}px`,
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              overflow: 'hidden',
            },
          },
            it.detail
              ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11.5, scale, 8.5), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
              : null,
            renderBullets(it.bullets, theme, compact, scale),
          ),
        )),
      ),
      base != null
        ? h('div', {
          style: {
            background: theme.accentSoft,
            border: '1px solid ' + theme.accentBorder,
            borderLeft: '4px solid ' + theme.primary,
            borderRadius: '8px',
            padding: compact ? '4px 8px' : `${scPad(8, scale, 4)}px ${scPad(14, scale, 8)}px`,
            textAlign: 'center',
            flexShrink: 0,
          },
        },
          h('div', { style: { fontSize: compact ? '9px' : scPx(13, scale, 9.5), fontWeight: 700, color: theme.primary } }, base.title),
          base.bullets && base.bullets.length > 0
            ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11, scale, 8.5), color: theme.textSub, marginTop: '2px' } }, base.bullets.join(' · '))
            : (base.detail ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11, scale, 8.5), color: theme.textSub, marginTop: '2px' } }, base.detail) : null),
        )
        : null,
    )
  }

  if (layout === 'hub-spoke') {
    const part = partitionHubSpokeItems(items)
    if (part == null) return null
    const { hub, left, right } = part
    const renderSpokeColumn = (spokes: readonly PptSlideItem[], isRight: boolean): unknown => h('div', {
      style: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: compact ? '5px' : (String(scPad(10, scale, 5)) + 'px'),
      },
    },
      ...spokes.map((it, idx) => h('div', {
        key: (isRight ? 'r-' : 'l-') + String(idx),
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: compact ? '3px' : '6px',
          flexDirection: isRight ? 'row' : 'row-reverse',
          minHeight: 0,
        },
      },
        h('svg', { width: compact ? 10 : 18, height: compact ? 10 : 16, viewBox: '0 0 18 16', style: { flexShrink: 0 } },
          h('path', {
            d: isRight ? 'M2 8h12M10 4l4 4-4 4' : 'M16 8H4M8 4L4 8l4 4',
            fill: 'none',
            stroke: theme.accent,
            strokeWidth: 2,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        ),
        h('div', {
          'data-ppt-card': '1',
          style: {
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            background: theme.cardBg,
            border: '1px solid ' + theme.cardBorder,
            borderLeft: isRight ? ('3px solid ' + theme.accent) : ('1px solid ' + theme.cardBorder),
            borderRight: !isRight ? ('3px solid ' + theme.accent) : ('1px solid ' + theme.cardBorder),
            borderRadius: '8px',
            padding: compact ? '5px 7px' : `${scPad(10, scale, 5)}px ${scPad(12, scale, 7)}px`,
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
            overflow: 'hidden',
          },
        },
          h('div', { style: { fontSize: compact ? '9px' : scPx(12.5, scale, 9.2), fontWeight: 700, color: theme.textMain } }, it.title),
          it.detail
            ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11, scale, 8.5), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
            : null,
        ),
      )),
    )

    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        alignItems: 'center',
        gap: compact ? '4px' : (String(scPad(10, scale, 5)) + 'px'),
      },
    },
      renderSpokeColumn(left, false),
      h('div', {
        'data-ppt-card': '1',
        style: {
          width: '28%',
          flexShrink: 0,
          background: theme.primary,
          color: '#ffffff',
          border: '2px solid ' + theme.accent,
          borderRadius: '12px',
          padding: compact ? '8px 6px' : `${scPad(18, scale, 10)}px ${scPad(14, scale, 8)}px`,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          gap: compact ? '3px' : (String(scPad(8, scale, 4)) + 'px'),
          alignSelf: 'center',
          minHeight: compact ? '60%' : '56%',
          maxHeight: '100%',
          overflow: 'hidden',
          boxSizing: 'border-box',
        },
      },
        h('div', { style: { fontSize: compact ? '7px' : scPx(10, scale, 8), fontWeight: 700, letterSpacing: '0.12em', color: theme.coverAccent ?? theme.coverMuted, whiteSpace: 'nowrap', flexShrink: 0 } },
          hub.metric || 'CORE HUB'),
        h('div', { style: { fontSize: compact ? '10.5px' : scPx(16, scale, 11), fontWeight: 700, lineHeight: 1.3 } }, hub.title),
        hub.detail
          ? h('div', { style: { fontSize: compact ? '7.5px' : scPx(11.5, scale, 8.5), color: theme.coverMuted, lineHeight: bodyLineH } }, hub.detail)
          : null,
      ),
      renderSpokeColumn(right, true),
    )
  }

  if (layout === 'chart-bar') {
    const entries = computeBarChartEntries(items)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        alignItems: 'stretch',
        gap: compact ? '6px' : (String(scPad(14, scale, 8)) + 'px'),
      },
    },
      h('div', {
        'data-ppt-card': '1',
        style: {
          flex: 1.6,
          minWidth: 0,
          minHeight: 0,
          background: theme.cardBg,
          border: '1px solid ' + theme.cardBorder,
          borderRadius: '8px',
          padding: compact ? '7px 9px' : `${scPad(14, scale, 8)}px ${scPad(16, scale, 10)}px`,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-around',
          gap: compact ? '4px' : (String(scPad(8, scale, 4)) + 'px'),
          overflow: 'hidden',
        },
      },
        ...entries.map((entry, idx) => h('div', {
          key: String(idx),
          style: { display: 'flex', flexDirection: 'column', gap: compact ? '2px' : '4px' },
        },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' } },
            h('span', { style: { fontSize: compact ? '8.5px' : scPx(12, scale, 9), fontWeight: 700, color: theme.textMain } }, entry.item.title),
            h('span', { style: { fontSize: compact ? '8.5px' : scPx(12.5, scale, 9), fontWeight: 700, color: idx === 0 ? theme.primary : theme.accent, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', flexShrink: 0 } }, entry.label),
          ),
          h('div', {
            style: {
              width: '100%',
              height: compact ? '8px' : (String(scPad(14, scale, 8)) + 'px'),
              background: theme.accentSoft,
              borderRadius: '999px',
              overflow: 'hidden',
            },
          },
            h('div', {
              style: {
                width: String(Math.round(entry.ratio * 100)) + '%',
                height: '100%',
                background: idx === 0 ? theme.primary : theme.accent,
                borderRadius: '999px',
              },
            }),
          ),
        )),
      ),
      h('div', {
        'data-ppt-card': '1',
        style: {
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          background: theme.accentSoft,
          border: '1px solid ' + theme.accentBorder,
          borderTop: '4px solid ' + theme.primary,
          borderRadius: '8px',
          padding: compact ? '7px 8px' : `${scPad(14, scale, 8)}px ${scPad(15, scale, 9)}px`,
          display: 'flex',
          flexDirection: 'column',
          gap: compact ? '4px' : (String(scPad(8, scale, 4)) + 'px'),
          overflow: 'hidden',
        },
      },
        h('div', { style: { fontSize: compact ? '9px' : scPx(13, scale, 9.5), fontWeight: 700, color: theme.primary } }, '核心解读要点'),
        renderBullets(
          entries.slice(0, 5).map((e) => {
            const det = (e.item.detail ?? '').trim() || (e.item.bullets?.[0] ?? '')
            return det !== '' ? `${e.item.title}（${e.label}）：${det}` : `${e.item.title}：${e.label}`
          }),
          theme,
          compact,
          scale,
        ),
      ),
    )
  }

  if (layout === 'kpi') {
    const cols = Math.min(4, Math.max(2, items.length))
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gap: compact ? '6px' : (String(scPad(14, scale, 7)) + 'px'),
        alignContent: 'center',
      },
    },
      ...items.slice(0, 4).map((it, idx) => h('div', {
        key: String(idx),
        'data-ppt-card': '1',
        style: {
          minHeight: 0,
          background: theme.cardBg,
          border: '1px solid ' + theme.cardBorder,
          borderTop: '4px solid ' + theme.accent,
          borderRadius: '8px',
          padding: compact ? '8px' : `${scPad(18, scale, 10)}px ${scPad(16, scale, 10)}px`,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: compact ? '3px' : (String(scPad(8, scale, 4)) + 'px'),
          overflow: 'hidden',
        },
      },
        h('div', {
          style: {
            fontSize: compact ? '14px' : scPx(28, scale, 18),
            fontWeight: 800,
            color: theme.accent,
            lineHeight: 1.15,
          },
        }, it.metric || String(idx + 1)),
        h('div', { style: { fontSize: compact ? '9.5px' : scPx(14, scale, 10), fontWeight: 700, color: theme.textMain } }, it.title),
        it.detail
          ? h('div', { style: { fontSize: compact ? '8.5px' : scPx(12, scale, 9), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
          : null,
      )),
    )
  }

  if (layout === 'process') {
    const list = items.slice(0, 5)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        alignItems: 'stretch',
        gap: compact ? '4px' : (String(scPad(8, scale, 4)) + 'px'),
        padding: compact ? '4px 0' : `${scPad(10, scale, 4)}px 0`,
      },
    },
      ...list.flatMap((it, idx) => {
        const card = h('div', {
          key: 'step-' + String(idx),
          'data-ppt-card': '1',
          style: {
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            background: theme.cardBg,
            border: '1px solid ' + theme.cardBorder,
            borderRadius: '8px',
            padding: compact ? '6px' : `${scPad(14, scale, 7)}px ${scPad(12, scale, 7)}px`,
            display: 'flex',
            flexDirection: 'column',
            gap: compact ? '4px' : (String(scPad(8, scale, 4)) + 'px'),
            overflow: 'hidden',
          },
        },
          h('div', {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              alignSelf: 'flex-start',
              padding: compact ? '1px 5px' : '3px 9px',
              borderRadius: '999px',
              background: theme.primary,
              color: '#ffffff',
              fontSize: compact ? '8px' : scPx(11, scale, 8.5),
              fontWeight: 700,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          }, it.metric || String(idx + 1).padStart(2, '0')),
          h('div', { style: { fontSize: compact ? '9.5px' : scPx(13.5, scale, 9.5), fontWeight: 700, color: theme.textMain, lineHeight: 1.3 } }, it.title),
          it.detail
            ? h('div', { style: { fontSize: compact ? '8px' : scPx(12, scale, 8.8), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
            : null,
          renderBullets(it.bullets, theme, compact, scale),
        )
        if (idx === list.length - 1) return [card]
        const arrow = h('div', {
          key: 'arr-' + String(idx),
          style: { display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
        },
          h('svg', { width: compact ? 10 : 18, height: compact ? 10 : 18, viewBox: '0 0 18 18' },
            h('path', { d: 'M3 9h10M10 5l4 4-4 4', fill: 'none', stroke: theme.accent, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
          ),
        )
        return [card, arrow]
      }),
    )
  }

  if (layout === 'layers') {
    const list = items.slice(0, 5)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: compact ? '5px' : (String(scPad(10, scale, 5)) + 'px'),
      },
    },
      ...list.map((it, idx) => h('div', {
        key: String(idx),
        'data-ppt-card': '1',
        style: {
          flex: list.length >= 4 ? '1 1 0' : '0 1 auto',
          minHeight: 0,
          background: theme.cardBg,
          border: '1px solid ' + theme.cardBorder,
          borderRadius: '8px',
          display: 'flex',
          alignItems: 'stretch',
          overflow: 'hidden',
        },
      },
        h('div', {
          style: {
            width: compact ? '56px' : '158px',
            flexShrink: 0,
            background: idx === 0 ? theme.primary : (idx === 1 ? theme.accent : theme.accentSoft),
            color: idx <= 1 ? '#ffffff' : theme.primary,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: compact ? '4px' : `${scPad(10, scale, 4)}px 10px`,
            fontSize: compact ? '8.5px' : scPx(12.5, scale, 8.5),
            fontWeight: 700,
            textAlign: 'center',
            whiteSpace: 'nowrap',
          },
        }, it.tag || it.metric || ('第 ' + String(idx + 1) + ' 层')),
        h('div', {
          'data-ppt-card': '1',
          style: {
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            padding: compact ? '5px 8px' : `${scPad(9, scale, 5)}px ${scPad(14, scale, 8)}px`,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-start',
            overflow: 'hidden',
          },
        },
          h('div', { style: { margin: 'auto 0', display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 } },
            h('div', { style: { fontSize: compact ? '9.5px' : scPx(14.25, scale, 9.2), fontWeight: 700, color: theme.textMain, lineHeight: 1.28 } }, it.title),
            it.bullets && it.bullets.length > 0
              ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '2px' } },
                ...it.bullets.map((b, bi) => h('span', {
                  key: String(bi),
                  style: {
                    fontSize: compact ? '8px' : scPx(11.5, scale, 8.2),
                    padding: compact ? '1px 5px' : '3px 10px',
                    borderRadius: '5px',
                    background: theme.accentSoft,
                    border: '1px solid ' + theme.accentBorder,
                    color: theme.textMain,
                  },
                }, b)),
              )
              : (it.detail ? h('div', { style: { fontSize: compact ? '8px' : scPx(12, scale, 8.2), color: theme.textSub, lineHeight: bodyLineH } }, it.detail) : null),
          ),
        ),
      )),
    )
  }

  if (layout === 'compare') {
    const left = items.find((i) => i.tag === 'left') ?? items[0]
    const right = items.find((i) => i.tag === 'right') ?? items[1] ?? items[0]
    const cols = [
      { item: left, isRight: false },
      { item: right, isRight: true },
    ]
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        gap: compact ? '8px' : (String(scPad(18, scale, 10)) + 'px'),
        alignItems: 'stretch',
      },
    },
      ...cols.map(({ item, isRight }, idx) => h('div', {
        key: String(idx),
        'data-ppt-card': '1',
        style: {
          minHeight: 0,
          background: isRight ? theme.accentSoft : theme.cardBg,
          border: '1px solid ' + (isRight ? theme.accentBorder : theme.cardBorder),
          borderTop: '4px solid ' + (isRight ? theme.accent : '#94a3b8'),
          borderRadius: '8px',
          padding: compact ? '8px' : `${scPad(16, scale, 9)}px ${scPad(18, scale, 10)}px`,
          display: 'flex',
          flexDirection: 'column',
          gap: compact ? '4px' : (String(scPad(8, scale, 4)) + 'px'),
          overflow: 'hidden',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
          h('span', {
            style: {
              fontSize: compact ? '8px' : scPx(11, scale, 8.5),
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: '999px',
              background: isRight ? theme.accent : '#64748b',
              color: '#ffffff',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          }, item.metric || (isRight ? '目标方案' : '现状对比')),
          h('span', { style: { fontSize: compact ? '10px' : scPx(14.5, scale, 10), fontWeight: 700, color: theme.textMain, minWidth: 0 } }, item.title),
        ),
        item.detail
          ? h('div', { style: { fontSize: compact ? '8.5px' : scPx(12.5, scale, 9), color: theme.textSub, lineHeight: bodyLineH } }, item.detail)
          : null,
        renderBullets(item.bullets, theme, compact, scale),
      )),
    )
  }

  if (layout === 'matrix') {
    const list = items.slice(0, 4)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        gridTemplateRows: 'repeat(2, minmax(0, 1fr))',
        gap: compact ? '6px' : (String(scPad(12, scale, 6)) + 'px'),
      },
    },
      ...list.map((it, idx) => h('div', {
        key: String(idx),
        'data-ppt-card': '1',
        style: {
          minHeight: 0,
          background: theme.cardBg,
          border: '1px solid ' + theme.cardBorder,
          borderRadius: '8px',
          padding: compact ? '6px 8px' : `${scPad(13, scale, 7)}px ${scPad(15, scale, 9)}px`,
          display: 'flex',
          flexDirection: 'column',
          gap: compact ? '3px' : (String(scPad(6, scale, 3)) + 'px'),
          overflow: 'hidden',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
          h('span', {
            style: {
              fontSize: compact ? '8px' : scPx(11, scale, 8.5),
              fontWeight: 700,
              padding: '2px 7px',
              borderRadius: '4px',
              background: theme.accentSoft,
              color: theme.primary,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          }, it.tag || it.metric || ('象限 ' + String(idx + 1))),
          h('span', { style: { fontSize: compact ? '9.5px' : scPx(13.5, scale, 9.5), fontWeight: 700, color: theme.textMain, minWidth: 0 } }, it.title),
        ),
        it.detail
          ? h('div', { style: { fontSize: compact ? '8px' : scPx(12, scale, 8.8), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
          : null,
        renderBullets(it.bullets, theme, compact, scale),
      )),
    )
  }

  if (layout === 'timeline') {
    const list = items.slice(0, 5)
    return h('div', {
      style: {
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: compact ? '6px' : (String(scPad(14, scale, 7)) + 'px'),
      },
    },
      // 水平轴线 + 里程碑圆点
      h('div', { style: { position: 'relative', display: 'grid', gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))`, gap: compact ? '6px' : (String(scPad(12, scale, 6)) + 'px'), alignItems: 'center', flexShrink: 0 } },
        h('div', {
          style: {
            position: 'absolute',
            left: '6%',
            right: '6%',
            top: '50%',
            height: '2px',
            background: theme.accentBorder,
            transform: 'translateY(-50%)',
          },
        }),
        ...list.map((it, idx) => h('div', {
          key: 'node-' + String(idx),
          style: { position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' },
        },
          h('div', {
            style: {
              padding: compact ? '1px 6px' : '3px 10px',
              borderRadius: '999px',
              background: theme.primary,
              color: '#ffffff',
              fontSize: compact ? '8px' : scPx(11, scale, 8.5),
              fontWeight: 700,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          }, it.metric || ('阶段 ' + String(idx + 1))),
        )),
      ),
      h('div', { style: { flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))`, gap: compact ? '6px' : (String(scPad(12, scale, 6)) + 'px') } },
        ...list.map((it, idx) => h('div', {
          key: 'card-' + String(idx),
          'data-ppt-card': '1',
          style: {
            minHeight: 0,
            background: theme.cardBg,
            border: '1px solid ' + theme.cardBorder,
            borderRadius: '8px',
            padding: compact ? '6px' : (String(scPad(12, scale, 6)) + 'px'),
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            overflow: 'hidden',
          },
        },
          h('div', { style: { fontSize: compact ? '9px' : scPx(13, scale, 9.2), fontWeight: 700, color: theme.textMain, lineHeight: 1.3 } }, it.title),
          it.detail
            ? h('div', { style: { fontSize: compact ? '8px' : scPx(11.5, scale, 8.5), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
            : null,
          renderBullets(it.bullets, theme, compact, scale),
        )),
      ),
    )
  }

  // 默认 cards：3-6 张并列卡片网格
  const list = items.slice(0, 6)
  const cols = list.length <= 2 ? 2 : (list.length === 4 ? 2 : 3)
  const rows = Math.ceil(list.length / cols)
  return h('div', {
    style: {
      flex: 1,
      minHeight: 0,
      display: 'grid',
      gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
      gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      gap: compact ? '6px' : (String(scPad(12, scale, 6)) + 'px'),
      alignContent: 'stretch',
    },
  },
    ...list.map((it, idx) => h('div', {
      key: String(idx),
      'data-ppt-card': '1',
      style: {
        minHeight: 0,
        background: theme.cardBg,
        border: '1px solid ' + theme.cardBorder,
        borderTop: '3px solid ' + theme.accent,
        borderRadius: '8px',
        padding: compact ? '6px 8px' : `${scPad(14, scale, 7)}px ${scPad(15, scale, 8)}px`,
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '3px' : (String(scPad(6, scale, 3)) + 'px'),
        overflow: 'hidden',
      },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
        h('span', {
          style: {
            fontSize: compact ? '8px' : scPx(11, scale, 8.5),
            fontWeight: 700,
            color: theme.accent,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          },
        }, it.metric || String(idx + 1).padStart(2, '0')),
        h('span', { style: { fontSize: compact ? '9.5px' : scPx(14.25, scale, 9.2), fontWeight: 700, color: theme.textMain, minWidth: 0, lineHeight: 1.3 } }, it.title),
      ),
      it.detail
        ? h('div', { style: { fontSize: compact ? '8px' : scPx(12, scale, 8.2), color: theme.textSub, lineHeight: bodyLineH } }, it.detail)
        : null,
      renderBullets(it.bullets, theme, compact, scale),
    )),
  )
}

function renderContentSlide(
  deck: PptDeck,
  slide: PptSlide,
  theme: PptThemeSpec,
  vars: Readonly<Record<string, string>>,
  slideIndex: number,
  totalSlides: number,
  compact: boolean,
  scale: number,
  bodyRef: { current: HTMLDivElement | null },
  hasOverflow: boolean,
  resolveImageUrl?: (rel: string) => string,
  contentLogoUrl = '',
  contentLogoAlign: PptContentLogoAlign = 'right',
): unknown {
  const title = resolveText(slide.title, vars) || '未命名内容页'
  const sectionTitle = resolveText(slide.sectionTitle, vars)
  const takeaway = resolveText(slide.takeaway, vars)
  const showHeaderLogo = contentLogoUrl !== ''
  const stageFonts = computePptStageFontSizes(scale)
  const headerLogoImg = showHeaderLogo
    ? h('img', {
      src: contentLogoUrl,
      alt: theme.name + ' 角标 Logo',
      style: {
        height: compact ? '9px' : '26px',
        maxWidth: compact ? '46px' : '140px',
        width: 'auto',
        objectFit: 'contain',
        display: 'block',
        flexShrink: 0,
      },
    })
    : null
  const pageNumEl = h('div', {
    style: {
      fontSize: compact ? '8px' : '15px',
      color: theme.textMuted,
      fontVariantNumeric: 'tabular-nums',
      flexShrink: 0,
      whiteSpace: 'nowrap',
    },
  }, String(slideIndex + 1) + ' / ' + String(totalSlides))

  return h('div', {
    style: {
      position: 'relative',
      width: '100%',
      height: '100%',
      background: theme.canvasBg,
      color: theme.textMain,
      display: 'flex',
      flexDirection: 'column',
      padding: compact ? '4% 4.8% 3%' : '3.5% 4.8% 2.6%',
      boxSizing: 'border-box',
      borderTop: (compact ? '4px' : '6px') + ' solid ' + (theme.topBar ?? theme.primary),
      gap: compact ? '5px' : (String(scPad(10, scale, 5)) + 'px'),
      overflow: 'hidden',
    },
  },
    // 页眉区（支持角标 Logo 左上角 / 右上角页码左侧轻展示，绝不挤占主标题或与页码重叠）
    showHeaderLogo && contentLogoAlign === 'left'
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: compact ? '2px' : '5px', flexShrink: 0 } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' } },
          h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: compact ? '5px' : '10px', minWidth: 0 } },
            headerLogoImg,
            sectionTitle !== ''
              ? [
                h('span', { key: 'sep', style: { width: '1px', height: compact ? '8px' : '14px', background: theme.cardBorder, flexShrink: 0 } }),
                h('div', {
                  key: 'sec',
                  style: {
                    fontSize: compact ? '8px' : (String(stageFonts.sectionPx) + 'px'),
                    fontWeight: 600,
                    color: theme.accent,
                    letterSpacing: '0.02em',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                }, sectionTitle),
              ]
              : null,
          ),
          pageNumEl,
        ),
        h('div', {
          style: {
            fontSize: compact ? '12px' : (String(stageFonts.titlePx) + 'px'),
            fontWeight: 700,
            color: theme.primary,
            lineHeight: 1.24,
          },
        }, title),
      )
      : h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexShrink: 0 } },
        h('div', { style: { minWidth: 0, flex: 1 } },
          sectionTitle !== ''
            ? h('div', {
              style: {
                fontSize: compact ? '8px' : (String(stageFonts.sectionPx) + 'px'),
                fontWeight: 600,
                color: theme.accent,
                letterSpacing: '0.02em',
                marginBottom: '3px',
              },
            }, sectionTitle)
            : null,
          h('div', {
            style: {
              fontSize: compact ? '12px' : (String(stageFonts.titlePx) + 'px'),
              fontWeight: 700,
              color: theme.primary,
              lineHeight: 1.24,
            },
          }, title),
        ),
        h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: compact ? '5px' : '14px', flexShrink: 0 } },
          headerLogoImg,
          pageNumEl,
        ),
      ),
    // 一句话主结论条
    takeaway !== ''
      ? h('div', {
        style: {
          background: theme.accentSoft,
          borderLeft: '4px solid ' + theme.accent,
          borderRadius: '0 8px 8px 0',
          padding: compact ? '4px 8px' : `${scPad(7, scale, 4)}px 16px`,
          fontSize: compact ? '9px' : (String(stageFonts.takeawayPx) + 'px'),
          fontWeight: 600,
          color: theme.textMain,
          lineHeight: 1.38,
          flexShrink: 0,
        },
      }, takeaway)
      : null,
    // 原生矢量图示/图文主体区（与页脚物理隔离，严禁压过底部页脚）
    h('div', {
      ref: bodyRef,
      style: {
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        marginBottom: compact ? '2px' : '6px',
      },
    },
      renderContentBody(slide, theme, compact, scale, resolveImageUrl),
    ),
    // 非 compact 预览态溢出轻提示（悬浮在右下角页脚上方）
    !compact && hasOverflow
      ? h('div', {
        role: 'status',
        style: {
          position: 'absolute',
          right: '4.8%',
          bottom: '7.6%',
          zIndex: 3,
          background: 'rgba(255, 251, 235, 0.96)',
          border: '1px solid #fcd34d',
          color: '#92400e',
          fontSize: '14.5px',
          fontWeight: 500,
          padding: '5px 13px',
          borderRadius: '999px',
          boxShadow: '0 2px 8px rgba(15, 23, 42, 0.08)',
          pointerEvents: 'none',
          whiteSpace: 'nowrap',
        },
      }, '本页内容偏满，可点上方「字号 -」或精简要点')
      : null,
    // 页脚区（固定底部安全隔离层）
    h('div', {
      style: {
        flexShrink: 0,
        position: 'relative',
        zIndex: 2,
        background: theme.canvasBg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderTop: '1px solid ' + theme.cardBorder,
        paddingTop: compact ? '3px' : '8px',
        fontSize: compact ? '7.5px' : '14px',
        color: theme.textMuted,
      },
    },
      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '82%' } }, resolveText(deck.title, vars)),
      h('span', { style: { flexShrink: 0, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }, 'P' + String(slideIndex + 1)),
    ),
  )
}

export function PptCanvas(props: PptCanvasProps): unknown {
  const theme = props.themeSpec ?? getPptTheme(props.deck.themeId)
  const coverLogoUrl = theme.coverLogoUrl?.trim() || theme.logoUrl?.trim() || ''
  const endingLogoUrl = theme.endingSameAsCover === false
    ? (theme.endingLogoUrl?.trim() ?? '')
    : (theme.endingLogoUrl?.trim() || coverLogoUrl)
  const contentLogoUrl = theme.contentLogoUrl?.trim()
    || (theme.logoPlacement === 'all' ? coverLogoUrl : '')
  const contentLogoAlign: PptContentLogoAlign = theme.contentLogoAlign === 'left' ? 'left' : 'right'
  const compact = props.compact === true
  const effScale = props.slide.kind === 'content'
    ? (props.slide.fontScale ?? computeAutoSlideFontScale(props.slide))
    : (props.slide.kind === 'toc' ? (props.slide.fontScale ?? 1) : 1)
  const spec = resolvePptAspectSpec(props.deck.aspect)
  const outerRef = useRef<HTMLDivElement | null>(null)
  const [containerW, setContainerW] = useState<number>(spec.stageW)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [hasOverflow, setHasOverflow] = useState(false)

  // 非 compact 主画布以 spec.stageW×spec.stageH 真实 96DPI 基准等比缩放，彻底绕开中文环境 12px 最小字号锁死
  useEffect(() => {
    if (compact) return
    const el = outerRef.current
    if (el == null) return
    const sync = (): void => {
      const w = el.clientWidth
      if (w > 0) setContainerW((prev) => (Math.abs(prev - w) < 0.5 ? prev : w))
    }
    sync()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(() => sync())
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [compact, spec.aspect])

  useEffect(() => {
    if (compact || props.slide.kind !== 'content') {
      setHasOverflow(false)
      props.onOverflowChange?.(false)
      return
    }
    const measure = (): void => {
      const el = bodyRef.current
      if (el == null) return
      let over = el.scrollHeight > el.clientHeight + 2
      if (!over) {
        const cards = el.querySelectorAll('[data-ppt-card="1"]')
        for (let i = 0; i < cards.length; i += 1) {
          const c = cards[i] as HTMLElement
          if (c.scrollHeight > c.clientHeight + 3) {
            over = true
            break
          }
        }
      }
      setHasOverflow((prev) => (prev === over ? prev : over))
      props.onOverflowChange?.(over)
    }
    const rafId = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(measure)
      : (setTimeout(measure, 0) as unknown as number)
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function' && bodyRef.current != null) {
      ro = new ResizeObserver(() => measure())
      ro.observe(bodyRef.current)
    }
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      else clearTimeout(rafId)
      ro?.disconnect()
    }
  }, [compact, props.slide, effScale, props.deck.themeId, spec.aspect])

  const sectionNum = props.deck.slides
    .slice(0, props.slideIndex + 1)
    .filter((s) => s.kind === 'section').length || 1

  let inner: unknown
  if (props.slide.kind === 'cover') {
    inner = renderCoverSlide(props.slide, theme, props.formVars, compact, coverLogoUrl)
  } else if (props.slide.kind === 'toc') {
    inner = renderTocSlide(props.deck, props.slide, theme, props.formVars, compact, effScale, contentLogoUrl, contentLogoAlign)
  } else if (props.slide.kind === 'section') {
    inner = renderSectionSlide(props.slide, theme, props.formVars, sectionNum, compact, contentLogoUrl, contentLogoAlign)
  } else if (props.slide.kind === 'ending') {
    inner = renderEndingSlide(props.slide, theme, props.formVars, compact, endingLogoUrl)
  } else {
    inner = renderContentSlide(
      props.deck,
      props.slide,
      theme,
      props.formVars,
      props.slideIndex,
      props.totalSlides,
      compact,
      effScale,
      bodyRef,
      hasOverflow,
      props.resolveImageUrl,
      contentLogoUrl,
      contentLogoAlign,
    )
  }

  const stageScale = containerW / spec.stageW

  return h('div', {
    ref: outerRef,
    className: 'sw-ppt-canvas',
    'data-aspect': spec.aspect,
    'data-theme': theme.id,
    'data-kind': props.slide.kind,
    'data-layout': props.slide.layout ?? '',
    'data-font-scale': String(effScale),
    'data-stage-size': compact ? '' : `${spec.stageW}x${spec.stageH}`,
    style: {
      position: 'relative',
      width: '100%',
      aspectRatio: spec.cssAspect,
      fontFamily: 'var(--sw-font-sans, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif)',
      borderRadius: compact ? '6px' : '10px',
      overflow: 'hidden',
      boxShadow: compact ? '0 1px 4px rgba(15,23,42,0.08)' : '0 8px 28px rgba(15,23,42,0.10)',
      border: '1px solid ' + theme.cardBorder,
      background: theme.canvasBg,
      userSelect: 'none',
    },
  },
    compact
      ? inner
      : h('div', {
        className: 'sw-ppt-stage',
        style: {
          position: 'absolute',
          left: 0,
          top: 0,
          width: String(spec.stageW) + 'px',
          height: String(spec.stageH) + 'px',
          transform: `scale(${stageScale})`,
          transformOrigin: 'top left',
        },
      }, inner),
  )
}
