import { createWriteStream } from "fs";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { afterEach, describe, expect, it } from "vitest";
import { ZipFile } from "yazl";
import {
  formatLocatedWikiGraphUri,
  parseLocatedWikiGraphUri,
} from "wiki-graph-core";

import { createWikiGraphSDK } from "./sdk.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map(async (path) => await rm(path, { force: true, recursive: true })),
  );
});

describe("PCEX conversion", () => {
  it.each([4, 5, 6, 7, 8, 9, 10, 11, 12, 13])(
    "creates sourced WIKG chapters with PDF locators from PCEX v%i",
    async (version) => {
      const root = await mkdtemp(join(tmpdir(), "wiki-graph-pcex-"));
      temporary.push(root);
      await writePcex(join(root, "book.pcex"), { version });
      const sdk = createWikiGraphSDK({
        cwd: root,
        stateDir: join(root, "state"),
      });
      try {
        const digest = "a".repeat(64);
        const result = await sdk.conversions.convert({
          input: {
            format: "pcex",
            path: "book.pcex",
            sourcePdf: { digest, name: "source.pdf" },
          },
          output: { format: "wikg", path: "book.wikg" },
          targetStage: "sourced",
        });
        expect(result).toMatchObject({
          chapterCount: 1,
          chapterPaths: [expect.any(String)],
          sourceArtifact: {
            digest,
            mediaType: "application/pdf",
            name: "source.pdf",
          },
        });
        const archive = await sdk.archives.open({
          kind: "standalone",
          path: "book.wikg",
        });
        const tree = await archive.getChapterTree();
        expect(tree.chapters).toHaveLength(1);
        const source = await archive.page(`${tree.chapters[0]!.uri}/source`);
        expect(source).toMatchObject({
          fragment: { sentenceCount: 1, text: "A😀 world." },
          type: "fragment",
        });
        const path = tree.chapters[0]!.uri.replace("wikg://chapter/", "");
        const located = formatLocatedWikiGraphUri(
          join(root, "book.wikg"),
          `wikg://chapter/${path}/source/locators`,
        );
        const parsed = parseLocatedWikiGraphUri(located);
        const locators = await (
          await sdk.archives.open({
            kind: "standalone",
            path: parsed.archivePath!,
            ...(parsed.objectUri === undefined
              ? {}
              : { objectUri: parsed.objectUri }),
          })
        ).list();
        expect(locators).toMatchObject({
          items: [
            {
              range: [1, 3],
              uri: `wikg://artifact/${digest.slice(0, 12)}#page=1&bbox=0.1,0.6,0.5,0.8`,
            },
            {
              range: [4, 9],
              uri: `wikg://artifact/${digest.slice(0, 12)}#page=1&bbox=0.5,0.6,0.9,0.8`,
            },
          ],
        });
      } finally {
        sdk.close();
      }
    },
  );

  it("imports v5 image fields with PDF provenance without changing the source", async () => {
    const root = await mkdtemp(join(tmpdir(), "wiki-graph-pcex-v5-"));
    temporary.push(root);
    const input = join(root, "book.pcex");
    await writePcex(input, {
      version: 5,
      chapterXml:
        '<chapter id="1" level="0"><flow><text role="body"><fragment page_index="1" source_order="0" bbox="100,400,500,800">Narrative.</fragment></text><standalone-asset><asset ref="image" page_index="1" bbox="100,900,900,1200"><title>Figure title. </title><content><p>Image description. </p></content><caption>Figure caption.</caption></asset></standalone-asset></flow></chapter>',
    });
    const original = await readFile(input);
    const sdk = createWikiGraphSDK({
      cwd: root,
      stateDir: join(root, "state"),
    });
    try {
      await sdk.conversions.convert({
        input: {
          format: "pcex",
          path: "book.pcex",
          sourcePdf: { digest: "c".repeat(64) },
        },
        output: { format: "wikg", path: "book.wikg" },
        targetStage: "sourced",
      });
      const archive = await sdk.archives.open({
        kind: "standalone",
        path: "book.wikg",
      });
      const tree = await archive.getChapterTree();
      const source = await archive.page(`${tree.chapters[0]!.uri}/source`);
      expect(source).toMatchObject({
        fragment: {
          text: "Narrative.\n\nFigure title. Image description. Figure caption.",
        },
      });
      const locators = await (
        await sdk.archives.open({
          kind: "standalone",
          path: "book.wikg",
          objectUri: `${tree.chapters[0]!.uri}/source/locators`,
        })
      ).list();
      expect(locators).toMatchObject({
        items: [
          {
            range: [1, 10],
            uri: `wikg://artifact/${"c".repeat(12)}#page=1&bbox=0.1,0.6,0.5,0.8`,
          },
          {
            range: [13, 60],
            uri: `wikg://artifact/${"c".repeat(12)}#page=1&bbox=0.1,0.4,0.9,0.55`,
          },
        ],
      });
      expect(await readFile(input)).toEqual(original);
    } finally {
      sdk.close();
    }
  });

  it.each([
    { version: 14, error: "PCEX manifest.json is invalid or unsupported." },
    {
      version: 13,
      sourceFormat: null,
      error: "PCEX v13 requires PDF source geometry.",
    },
    {
      version: 13,
      sourceFormat: "djvu",
      error: "PCEX v13 requires PDF source geometry.",
    },
  ])(
    "rejects unsupported PCEX input %j",
    async ({ version, sourceFormat, error }) => {
      const root = await mkdtemp(join(tmpdir(), "wiki-graph-pcex-future-"));
      temporary.push(root);
      await writePcex(join(root, "book.pcex"), { version, sourceFormat });
      const sdk = createWikiGraphSDK({
        cwd: root,
        stateDir: join(root, "state"),
      });
      try {
        await expect(
          sdk.conversions.convert({
            input: {
              format: "pcex",
              path: "book.pcex",
              sourcePdf: { digest: "d".repeat(64) },
            },
            output: { format: "wikg", path: "book.wikg" },
            targetStage: "sourced",
          }),
        ).rejects.toThrow(error);
      } finally {
        sdk.close();
      }
    },
  );

  it.each([4, 11, 12, 13])(
    "maps PCEX v%i source TOC to WIKG titles and paths",
    async (version) => {
      const root = await mkdtemp(join(tmpdir(), "wiki-graph-pcex-toc-"));
      temporary.push(root);
      await writePcex(join(root, "book.pcex"), { nestedToc: true, version });
      const sdk = createWikiGraphSDK({
        cwd: root,
        stateDir: join(root, "state"),
      });
      try {
        const result = await sdk.conversions.convert({
          input: {
            format: "pcex",
            path: "book.pcex",
            sourcePdf: { digest: "b".repeat(64) },
          },
          output: { format: "wikg", path: "book.wikg" },
          targetStage: "sourced",
        });
        expect(result.chapterPaths).toHaveLength(2);
        expect(result.chapterPaths?.some((path) => path.includes("/"))).toBe(
          true,
        );

        const archive = await sdk.archives.open({
          kind: "standalone",
          path: "book.wikg",
        });
        const tree = await archive.getChapterTree();
        expect(tree.chapters.map((chapter) => chapter.title)).toEqual([
          version >= 11 ? "Navigation label" : null,
          "Second heading",
        ]);
        expect(
          tree.chapters.every((chapter) =>
            chapter.uri.replace("wikg://chapter/", "").includes("/"),
          ),
        ).toBe(true);
      } finally {
        sdk.close();
      }
    },
  );
});

async function writePcex(
  path: string,
  options: {
    readonly nestedToc?: boolean;
    readonly version?: number;
    readonly sourceFormat?: string | null | undefined;
    readonly chapterXml?: string;
  } = {},
): Promise<void> {
  const version = options.version ?? 4;
  const zip = new ZipFile();
  zip.addBuffer(
    Buffer.from(
      JSON.stringify({
        format_version: version,
        ...(version === 13 && options.sourceFormat !== null
          ? { source_format: options.sourceFormat ?? "pdf" }
          : {}),
        producer: { name: "test", version: "1" },
        document: {
          title: "Test book",
          description: null,
          publisher: null,
          isbn: null,
          authors: [{ name: "Author" }],
          publication_date: null,
          language: "en",
        },
      }),
    ),
    "manifest.json",
  );
  zip.addBuffer(
    Buffer.from(
      '<pages index_base="1" coordinate_space="ocr_pixels" render_dpi="144"><page index="1" width="1000" height="2000"/></pages>',
    ),
    "pages.xml",
  );
  const chapterXml =
    options.chapterXml ??
    '<chapter id="1" level="0"><flow><text role="body"><fragment page_index="1" source_order="0" bbox="100,400,500,800">A😀 </fragment><fragment page_index="1" source_order="1" bbox="500,400,900,800">world.</fragment></text></flow></chapter>';
  zip.addBuffer(
    Buffer.from(version >= 6 ? addFragmentIdentities(chapterXml) : chapterXml),
    "chapters/chapter_1.xml",
  );
  if (options.nestedToc === true) {
    const secondChapter =
      '<chapter id="2" level="1"><flow><text role="heading" level="1"><fragment page_index="1" source_order="2" bbox="100,900,900,1200">Second heading</fragment></text></flow></chapter>';
    zip.addBuffer(
      Buffer.from(
        version >= 6 ? addFragmentIdentities(secondChapter) : secondChapter,
      ),
      "chapters/chapter_2.xml",
    );
    const toc =
      version >= 11
        ? '<toc page_indexes=""><item id="99" page_index="1" order="0" level="0" title="Part"><item id="1" page_index="1" order="0" level="1" title="Navigation label" /><item id="2" page_index="1" order="2" level="1" title="" /></item></toc>'
        : '<toc page_indexes=""><item id="99"><item id="1" /><item id="2" /></item></toc>';
    zip.addBuffer(Buffer.from(toc), "toc.xml");
  }
  zip.end();
  await new Promise<void>((resolve, reject) => {
    zip.outputStream
      .pipe(createWriteStream(path))
      .once("finish", resolve)
      .once("error", reject);
  });
}

function addFragmentIdentities(xml: string): string {
  return xml.replace(
    /(<fragment [^>]*? source_order="(\d+)")/gu,
    '$1 fragment_id="$2" source_start="0"',
  );
}
