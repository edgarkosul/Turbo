// core/visual.mjs
//
// Круг 9 — визуальные дефекты как проблемы фактшита.
//
// Два класса находок, которые PSI не показывает ПО УСТРОЙСТВУ (см. шапку
// scripts/visual-probe.mjs): страница закрыта полноэкранной заставкой до конца
// загрузки, и блоки со скролл-анимацией, которые не проявляются никогда. До этого
// круга их видел только `npm run visual` — глазами калибровщика. Здесь они
// становятся обычными проблемами: попадают в приоритизацию, получают карточку и
// прозу наравне с остальными.
//
// Здесь ЧИСТАЯ логика: браузер крутит scripts/visual-probe.mjs, а этот модуль
// только решает, что из замера считать дефектом. Поэтому он тестируется без
// браузера — как и весь core.

// Порог для заставки. Прелоадер, который уходит почти сразу за первой отрисовкой,
// дефектом не является: посетитель успевает увидеть мигание, а не ожидание. Порог
// назначен, а не измерен, поэтому держим его крупным и объяснимым: секунда — это
// уже пауза, которую человек замечает как «не загрузилось». На калибровке
// viewvision.ru задержка была 3972 мс — от порога далеко, вопрос не в его точности.
export const OVERLAY_DELAY_MS = 1000;

// Идентификаторы синтетические: аудитов Lighthouse под эти дефекты не существует,
// как и под 'image-format-unsupported'. Числа берём измеренные (задержка в мс),
// но metricSavings оставляем ПУСТЫМ: экономию никто не считал, а выдумать её —
// нарушить главное правило проекта. Место в отчёте им даёт factsheet явным
// закреплением дефектов вперёд, а не подогнанная цифра.
export function visualProblems(probe) {
  if (!probe || typeof probe !== 'object') return [];
  const out = [];

  const ov = probe.overlay;
  if (ov) {
    // goneAtMs === null — заставка не ушла за всё время замера. Это худший случай,
    // а не отсутствие данных: порогу его не подчиняем.
    const delay = ov.goneAtMs == null ? null : Math.round(ov.goneAtMs - (probe.fcpMs ?? 0));
    if (delay == null || delay >= OVERLAY_DELAY_MS) {
      out.push({
        id: 'visual-overlay-blocking',
        title: 'Содержимое закрыто заставкой до конца загрузки',
        score: 0,
        scoreDisplayMode: 'binary',
        metricSavings: {},
        isLcpRelated: false,
        numericValue: delay,
        numericUnit: 'millisecond',
        topResources: [],
        lcpNode: null,
        blockingBy: null,
      });
    }
  }

  if (Array.isArray(probe.stuck) && probe.stuck.length) {
    out.push({
      id: 'visual-content-not-revealed',
      title: 'Блоки со скролл-анимацией не проявляются',
      score: 0,
      scoreDisplayMode: 'binary',
      metricSavings: {},
      isLcpRelated: false,
      numericValue: probe.stuck.length,
      numericUnit: 'element',
      topResources: [],
      lcpNode: null,
      blockingBy: null,
    });
  }

  return out;
}

// Строки для отчёта — числа печатает КОД, а не модель. Пустой массив, если замера
// не было или он чист.
export function visualReportLines(probe) {
  if (!probe) return [];
  const lines = [];
  if (probe.fcpMs != null) lines.push(`первая отрисовка (FCP): ${Math.round(probe.fcpMs)} мс`);

  if (probe.overlay) {
    const { tag, cls, goneAtMs } = probe.overlay;
    const el = `<${tag}${cls ? ` class="${cls}"` : ''}>`;
    if (goneAtMs == null) {
      lines.push(`заставка ${el} не исчезла за всё время замера`);
    } else {
      const delay = Math.round(goneAtMs - (probe.fcpMs ?? 0));
      lines.push(`заставка ${el}: содержимое открылось на ${Math.round(goneAtMs)} мс`);
      lines.push(`посетитель ждал на ${delay} мс дольше, чем показывает FCP`);
    }
  } else {
    lines.push('заставки поверх страницы нет');
  }

  if (probe.stuck?.length) {
    lines.push(`не проявилось при прокрутке: ${probe.stuck.length} блок(ов)`);
    for (const s of probe.stuck.slice(0, 3)) lines.push(`  • «${s.text}»`);
  }
  return lines;
}

// Измеренные факты ПОД конкретной карточкой. Ровно та роль, что у «Какие файлы»
// у обычных проблем: у дефекта из браузера файла-виновника нет, а показать
// владельцу что-то проверяемое надо — иначе карточка выглядит как мнение.
export function visualCardLines(probe, groupId) {
  if (!probe) return [];
  if (groupId === 'overlay' && probe.overlay) {
    const { goneAtMs } = probe.overlay;
    // «В нашем браузере» — не украшение: в том же отчёте стоит FCP от PageSpeed, и
    // он ДРУГОЙ (там модельный троттлинг, здесь настоящий). Две цифры под одним
    // словом «первый показ» читались бы как противоречие.
    if (goneAtMs == null) return ['Проверено в нашем браузере: заставка не исчезла за всё время проверки'];
    return [`Проверено в нашем браузере: страница отрисовалась на ${Math.round(probe.fcpMs ?? 0)} мс, `
      + `а содержимое открылось только на ${Math.round(goneAtMs)} мс`];
  }
  if (groupId === 'hidden-content' && probe.stuck?.length) {
    const names = probe.stuck.slice(0, 3).map((s) => `«${s.text}»`).join(', ');
    return [`Проверено в нашем браузере — не появились при прокрутке: ${names}`];
  }
  return [];
}

// Качественный сигнал для модели: БЕЗ чисел, без имён классов и без текстов
// блоков. Числа подставит код, а имена блоков этого сайта в промпте сделали бы
// прозу непереиспользуемой — и, что хуже, кэш прозы (сигнатура не знает про
// замер) отдал бы чужие названия соседнему сайту.
export function visualSignal(probe, groupId) {
  if (!probe) return undefined;
  if (groupId === 'overlay') {
    return probe.overlay ? { neverGone: probe.overlay.goneAtMs == null } : undefined;
  }
  if (groupId === 'hidden-content') {
    return probe.stuck?.length ? { blocks: probe.stuck.length > 1 ? 'several' : 'one' } : undefined;
  }
  return undefined;
}
