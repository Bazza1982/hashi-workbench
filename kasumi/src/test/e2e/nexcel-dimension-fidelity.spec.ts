import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { expect, test, type Page } from '@playwright/test'

import {
  cssPixelsToExcelCharacterWidth,
  cssPixelsToPoints,
} from '../../../../shared/nexcel_workbook_dimensions.js'

type JsonRecord = Record<string, any>

const ARTEFACT_ID = 'dimension-fidelity-e2e'
const FIXTURE_PATH = fileURLToPath(
  new URL(
    '../../../../fixtures/ete/kasumi-nexcel-workbook-v2.ete/artefacts/art_nexcel_workbook_v2/payload.nexcel.json',
    import.meta.url
  )
)

function dimensionEnvelope(): JsonRecord {
  const envelope = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as JsonRecord
  const firstWorksheet = envelope.workbook.worksheets[0]
  firstWorksheet.table.fields[0].width = 8.43
  firstWorksheet.table.fields[1].width = 14
  firstWorksheet.table.rows[0].height = 18
  firstWorksheet.table.rows[1].height = 30
  firstWorksheet.merged_ranges[0].source_a1 = 'A1:B2'
  firstWorksheet.merged_ranges[0].end.row_id = firstWorksheet.table.rows[1].stable_id
  firstWorksheet.drawings[0].anchor.from = {
    row_id: firstWorksheet.table.rows[0].stable_id,
    field_id: firstWorksheet.table.fields[0].stable_id,
  }
  firstWorksheet.drawings[0].anchor.to = {
    row_id: firstWorksheet.table.rows[1].stable_id,
    field_id: firstWorksheet.table.fields[1].stable_id,
  }
  return envelope
}

async function installArtefactHost(page: Page, initialEnvelope = dimensionEnvelope()) {
  let envelope = structuredClone(initialEnvelope) as JsonRecord
  let revision = 9
  let writeAttempts = 0
  let conflictNext = false

  await page.route(`**/api/artefacts/kasumi-nexcel/${ARTEFACT_ID}`, async route => {
    const request = route.request()
    if (request.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            artefact: { artefact_id: ARTEFACT_ID, title: 'Dimension fidelity', revision },
            content: JSON.stringify(envelope),
          },
        }),
      })
      return
    }
    if (request.method() !== 'PUT') {
      await route.fulfill({ status: 405, contentType: 'application/json', body: '{}' })
      return
    }

    writeAttempts += 1
    const body = request.postDataJSON() as JsonRecord
    const expectedRevision = Number(body.expected_revision)
    if (
      conflictNext ||
      expectedRevision !== revision ||
      request.headers()['if-match'] !== String(revision)
    ) {
      conflictNext = false
      revision += 1
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'synthetic revision conflict', actual_revision: revision }),
      })
      return
    }

    envelope = JSON.parse(String(body.payload?.content ?? '{}')) as JsonRecord
    revision += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          artefact: { artefact_id: ARTEFACT_ID, title: body.payload?.title, revision },
          content: JSON.stringify(envelope),
        },
      }),
    })
  })

  return {
    conflictOnce() {
      conflictNext = true
    },
    get envelope() {
      return envelope
    },
    get writeAttempts() {
      return writeAttempts
    },
  }
}

async function openEmbeddedWorkbook(page: Page) {
  const origin = 'http://localhost:5173'
  const query = new URLSearchParams({
    mode: 'embed',
    type: 'nexcel',
    artefact_id: ARTEFACT_ID,
    host_api: origin,
    parent_origin: origin,
  })
  await page.goto(`/?${query}`)
  await page.getByTestId('grid-cell-0-0').waitFor({ timeout: 10_000 })
  await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '64px')
}

async function columnWidth(page: Page, index = 0): Promise<number> {
  const box = await page.getByTestId(`grid-column-header-${index}`).boundingBox()
  if (!box) throw new Error('Column header is not rendered')
  return box.width
}

async function rowHeight(page: Page, index = 0): Promise<number> {
  const box = await page.getByTestId(`grid-row-header-${index}`).boundingBox()
  if (!box) throw new Error('Row header is not rendered')
  return box.height
}

async function dragResize(page: Page, testId: string, deltaX: number, deltaY: number) {
  const handle = page.getByTestId(testId)
  const box = await handle.boundingBox()
  if (!box) throw new Error('Resize handle is not rendered')
  const startX = box.x + box.width / 2
  const startY = box.y + box.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 8 })
  await page.mouse.up()
}

async function setPromptValue(page: Page, trigger: () => Promise<void>, value: string) {
  page.once('dialog', dialog => dialog.accept(value))
  await trigger()
}

async function selectZoom(page: Page, percent: number) {
  await page.getByText('View', { exact: true }).hover()
  await page.getByText('Zoom', { exact: true }).hover()
  await page
    .getByText(new RegExp(`^${percent}%`, 'u'))
    .first()
    .click()
}

test.describe('Nexcel dimension fidelity', () => {
  test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })

  test('hydrates per-sheet dimensions, merged geometry and hidden review floors without sheet bleed', async ({
    page,
    browserName,
  }) => {
    const host = await installArtefactHost(page)
    await openEmbeddedWorkbook(page)

    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '64px')
    await expect(page.getByTestId('grid-column-header-1')).toHaveCSS('width', '103px')
    await expect(page.getByTestId('grid-row-header-0')).toHaveCSS('height', '24px')
    await expect(page.getByTestId('grid-row-header-1')).toHaveCSS('height', '40px')
    await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS('width', '167px')
    await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS('height', '64px')
    await expect(page.getByTestId('grid-cell-0-1')).toHaveCount(0)
    await expect(page.getByTestId('grid-cell-1-0')).toHaveCount(0)
    await expect(
      page.getByTestId('drawing-placeholder-drw_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
    ).toBeVisible()
    expect(host.writeAttempts).toBe(0)

    if (browserName === 'chromium') {
      await expect(page.getByTestId('nexcel-virtual-grid')).toHaveScreenshot(
        'nexcel-dimension-fidelity-grid.png',
        { animations: 'disabled' }
      )
    }

    await page.getByTestId('grid-column-header-0').click({ button: 'right' })
    await page.getByText('Hide Column', { exact: true }).click()
    await expect(page.getByTestId('grid-column-header-0')).toContainText('B')

    await page.getByRole('button', { name: /VeryHidden/u }).click()
    await expect(page.getByTestId('grid-column-header-0')).toContainText('A')
    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '40px')
    await expect(page.getByTestId('grid-row-header-0')).toHaveCSS('height', '20px')
    expect(host.writeAttempts).toBe(0)
  })

  test('keeps zoom view-only and persists one stable revision when a drag ends', async ({
    page,
  }) => {
    const host = await installArtefactHost(page)
    await openEmbeddedWorkbook(page)

    for (const percent of [50, 75, 100, 125, 150, 200]) {
      await selectZoom(page, percent)
      const scale = percent / 100
      const firstColumn = Math.round(64 * scale)
      const secondColumn = Math.round(103 * scale)
      await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', `${firstColumn}px`)
      await expect(page.getByTestId('grid-row-header-0')).toHaveCSS(
        'height',
        `${Math.round(24 * scale)}px`
      )
      await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS(
        'width',
        `${firstColumn + secondColumn}px`
      )
      await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS(
        'height',
        `${Math.round(24 * scale) + Math.round(40 * scale)}px`
      )
      expect(host.writeAttempts).toBe(0)
    }

    await selectZoom(page, 150)
    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '96px')
    await expect(page.getByTestId('grid-row-header-0')).toHaveCSS('height', '36px')
    await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS('width', '251px')
    expect(host.writeAttempts).toBe(0)

    await dragResize(page, 'grid-column-resize-0', 30, 0)
    await expect.poll(() => host.writeAttempts).toBe(1)
    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '126px')
    expect(host.envelope.workbook.worksheets[0].table.fields[0].width).toBe(
      cssPixelsToExcelCharacterWidth(84, 7)
    )

    await page.reload()
    await page.getByTestId('grid-cell-0-0').waitFor()
    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '84px')

    await dragResize(page, 'grid-row-resize-0', 0, 16)
    await expect.poll(() => host.writeAttempts).toBe(2)
    expect(host.envelope.workbook.worksheets[0].table.rows[0].height).toBe(cssPixelsToPoints(40))

    await page.reload()
    await page.getByTestId('grid-cell-0-0').waitFor()
    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '84px')
    await expect(page.getByTestId('grid-row-header-0')).toHaveCSS('height', '40px')
    await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS('width', '187px')
    await expect(page.getByTestId('grid-cell-0-0')).toHaveCSS('height', '80px')
  })

  test('auto-fit, prompt and reset each save at most one revision and survive reopen', async ({
    page,
  }) => {
    const host = await installArtefactHost(page)
    await openEmbeddedWorkbook(page)

    const columnHandle = page.getByTestId('grid-column-resize-0')
    const handleBox = await columnHandle.boundingBox()
    if (!handleBox) throw new Error('Column resize handle is not rendered')
    await page.mouse.dblclick(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
    await expect.poll(() => host.writeAttempts).toBe(1)

    await page.getByTestId('grid-column-header-0').click({ button: 'right' })
    await setPromptValue(
      page,
      () => page.getByText('Column Width...', { exact: true }).click(),
      '180'
    )
    await expect.poll(() => host.writeAttempts).toBe(2)
    expect(host.envelope.workbook.worksheets[0].table.fields[0].width).toBe(
      cssPixelsToExcelCharacterWidth(180, 7)
    )

    await page.getByTestId('grid-column-header-0').click({ button: 'right' })
    await page.getByText('Reset Width', { exact: true }).click()
    await expect.poll(() => host.writeAttempts).toBe(3)

    await page.getByTestId('grid-row-header-0').click({ button: 'right' })
    await setPromptValue(page, () => page.getByText('Row Height...', { exact: true }).click(), '44')
    await expect.poll(() => host.writeAttempts).toBe(4)
    expect(host.envelope.workbook.worksheets[0].table.rows[0].height).toBe(cssPixelsToPoints(44))

    await page.getByTestId('grid-row-header-0').click({ button: 'right' })
    await page.getByText('Reset Height', { exact: true }).click()
    await expect.poll(() => host.writeAttempts).toBe(5)

    await page.reload()
    await page.getByTestId('grid-cell-0-0').waitFor()
    expect(await columnWidth(page)).toBe(110)
    expect(await rowHeight(page)).toBe(24)
    expect(host.envelope.workbook.worksheets[0].table.fields[0].width).toBe(
      cssPixelsToExcelCharacterWidth(110, 7)
    )
    expect(host.envelope.workbook.worksheets[0].table.rows[0].height).toBe(cssPixelsToPoints(24))
  })

  test('rolls optimistic geometry back on a 409 and never retries over the newer revision', async ({
    page,
  }) => {
    const host = await installArtefactHost(page)
    await openEmbeddedWorkbook(page)
    host.conflictOnce()

    await page.getByTestId('grid-column-header-0').click({ button: 'right' })
    await setPromptValue(
      page,
      () => page.getByText('Column Width...', { exact: true }).click(),
      '180'
    )

    await expect.poll(() => host.writeAttempts).toBe(1)
    await expect(page.getByTestId('grid-column-header-0')).toHaveCSS('width', '64px')
    await expect(page.getByText(/synthetic revision conflict/u)).toBeVisible()
    expect(host.envelope.workbook.worksheets[0].table.fields[0].width).toBe(8.43)
  })
})
