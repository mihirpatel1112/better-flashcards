/**
 * @jest-environment jsdom
 *
 * obsidian-test-mocks needs a DOM (document) for UI classes like Notice,
 * so this suite runs in jsdom while the rest stays in node.
 */
import "obsidian-test-mocks/jest-setup";
import { App, Notice, TFile } from "obsidian-test-mocks/obsidian";
import type { App as ObsidianApp, TFile as ObsidianTFile } from "obsidian";
import { CardsService } from "src/services/cards";
import { Parser } from "src/services/parser";
import { Regex } from "src/conf/regex";
import type { Card } from "src/entities/card";
import type { ISettings } from "src/conf/settings";
import { createSettings } from "../helpers/settings";
import { setActiveDocument } from "../mocks/obsidian";
import { AnkiConnectMock } from "../mocks/anki-connect";

AnkiConnectMock.install();

beforeEach(() => {
  AnkiConnectMock.reset();
  setActiveDocument();
});

const noteIdInAnki = 1111111111111;
const notePath = "Note.md";

function setupService(
  files: Record<string, string> = {},
  settingOverrides: Partial<ISettings> = {}
): { cardsService: CardsService; app: App } {
  const app = App.createConfigured__({ files });
  const cardsService = new CardsService(
    app as unknown as ObsidianApp,
    createSettings(settingOverrides)
  );
  return { cardsService, app };
}

function noteFile(app: App): TFile {
  const file = app.vault.getAbstractFileByPath(notePath);
  if (!(file instanceof TFile)) {
    throw new Error(`${notePath} not found in mock vault`);
  }
  return file;
}

function noteFileForService(app: App): ObsidianTFile {
  return noteFile(app) as unknown as ObsidianTFile;
}

function generateInlineCard(content: string): Card {
  const settings = createSettings();
  const parser = new Parser(new Regex(settings), settings);
  const cards = parser.generateFlashcards(
    content,
    "Default",
    "Vault",
    "Note",
    []
  );
  return cards[0];
}

function mirrorCardAsAnkiNote(noteId: number, card: Card) {
  return {
    noteId,
    tags: [...card.tags],
    fields: {
      Front: { value: card.fields["Front"] },
      Back: { value: card.fields["Back"] },
    },
    cards: [7],
  };
}

describe("CardsService - parseGlobalTags", () => {
  const frontmatter = {
    tags: ["Knowledge", "parent/child", "[[My Note]]", 2024],
    "anki-tags": "tang2024, weiser",
    "single-tag": "demo",
  };

  test("parses a list", () => {
    const { cardsService } = setupService();
    expect(cardsService.parseGlobalTags(frontmatter)).toEqual([
      "Knowledge",
      "parent/child",
    ]);
  });

  test("rejects a scalar tag that Obsidian marks invalid", () => {
    const { cardsService } = setupService(
      {},
      { ankiTagsProperty: "anki-tags" }
    );
    expect(cardsService.parseGlobalTags(frontmatter)).toEqual([]);
  });

  test("keeps a single valid scalar tag unchanged", () => {
    const { cardsService } = setupService(
      {},
      { ankiTagsProperty: "single-tag" }
    );
    expect(cardsService.parseGlobalTags(frontmatter)).toEqual(["demo"]);
  });

  test("returns no tags when the property is empty or missing", () => {
    const disabled = setupService({}, { ankiTagsProperty: "" }).cardsService;
    expect(disabled.parseGlobalTags(frontmatter)).toEqual([]);
    const missing = setupService({}, { ankiTagsProperty: "x" }).cardsService;
    expect(missing.parseGlobalTags(frontmatter)).toEqual([]);
    expect(missing.parseGlobalTags(undefined)).toEqual([]);
  });
});

describe("CardsService - filterByUpdate", () => {
  const inlineCardContent = "Q :: A\n";
  const unknownNoteId = 9999999999999;
  const outdatedAnswer = "Outdated answer";
  const previousAnkiTags = ["old-tag"];

  test("creates everything when Anki has no cards", async () => {
    const { cardsService } = setupService();
    const card = generateInlineCard(inlineCardContent);
    const [toCreate, toUpdate] = cardsService.filterByUpdate(undefined, [card]);
    expect(toCreate).toEqual([card]);
    expect(toUpdate).toEqual([]);
  });

  test("matching card needs no work", async () => {
    const { cardsService } = setupService();
    const card = generateInlineCard(inlineCardContent);
    card.inserted = true;
    card.id = noteIdInAnki;
    const [toCreate, toUpdate] = cardsService.filterByUpdate(
      [mirrorCardAsAnkiNote(noteIdInAnki, card)],
      [card]
    );
    expect(toCreate).toEqual([]);
    expect(toUpdate).toEqual([]);
  });

  test("ignores tag case and escaped ampersands in the source link", () => {
    const { cardsService } = setupService();
    const card = generateInlineCard("Q :: A #Tang\n");
    card.inserted = true;
    card.id = noteIdInAnki;
    card.fields["Source"] = "<a href=\"obsidian://open?vault=V&file=N.md\">N</a>";
    const note = mirrorCardAsAnkiNote(noteIdInAnki, card);
    note.tags = ["tang"];
    const fields = {
      ...note.fields,
      Source: { value: card.fields["Source"].replace("&", "&amp;") },
    };
    const [, toUpdate] = cardsService.filterByUpdate(
      [{ ...note, fields }],
      [card]
    );
    expect(toUpdate).toEqual([]);
  });

  test("ignores HTML rewritten by Anki's editor", () => {
    const { cardsService } = setupService();
    const card = generateInlineCard("Q :: A\n");
    card.inserted = true;
    card.id = noteIdInAnki;
    card.fields["Back"] = "<a href=\"x?a&b\">N</a><br />\n<img src='i.png'>";
    const note = mirrorCardAsAnkiNote(noteIdInAnki, card);
    note.fields.Back.value =
      '<a href="x?a&amp;b">N</a><br>\n<img src="i.png">';
    const [, toUpdate] = cardsService.filterByUpdate([note], [card]);
    expect(toUpdate).toEqual([]);
  });

  test("ignores image quote rewrites in real parser HTML", () => {
    const { cardsService } = setupService();
    const card = generateInlineCard("See ![](i.png) :: Answer #Tang\n");
    card.inserted = true;
    card.id = noteIdInAnki;
    expect(card.fields["Front"]).toContain('<img src="i.png" alt="">');
    const note = mirrorCardAsAnkiNote(noteIdInAnki, card);
    note.fields.Front.value = card.fields["Front"].replace(
      '<img src="i.png" alt="">',
      "<img src='i.png' alt=\"\">"
    );
    const [, toUpdate] = cardsService.filterByUpdate([note], [card]);
    expect(toUpdate).toEqual([]);
  });

  test("changed card is scheduled for update with old tags", async () => {
    const { cardsService } = setupService();
    const card = generateInlineCard(inlineCardContent);
    card.inserted = true;
    card.id = noteIdInAnki;
    const changed = mirrorCardAsAnkiNote(noteIdInAnki, card);
    changed.fields.Back.value = outdatedAnswer;
    changed.tags = previousAnkiTags;
    const [toCreate, toUpdate] = cardsService.filterByUpdate([changed], [card]);
    expect(toCreate).toEqual([]);
    expect(toUpdate).toEqual([card]);
    expect(card.oldTags).toEqual(previousAnkiTags);
  });

  test("card missing in Anki goes back to create", async () => {
    const { cardsService } = setupService();
    const card = generateInlineCard(inlineCardContent);
    card.inserted = true;
    card.id = noteIdInAnki;
    const [toCreate] = cardsService.filterByUpdate(
      [mirrorCardAsAnkiNote(unknownNoteId, card)],
      [card]
    );
    expect(toCreate).toEqual([card]);
    expect(card.oldId).toBe(noteIdInAnki);
    expect(card.inserted).toBe(false);
  });
});

describe("CardsService - getCardsIds", () => {
  const inlineCardContent = "Q :: A\n";
  const ankiCardIds = [7, 8];

  test("collects anki card ids for inserted cards", async () => {
    const { cardsService } = setupService();
    const card = generateInlineCard(inlineCardContent);
    card.inserted = true;
    card.id = noteIdInAnki;
    const note = mirrorCardAsAnkiNote(noteIdInAnki, card);
    note.cards = ankiCardIds;
    expect(cardsService.getCardsIds([note], [card])).toEqual(ankiCardIds);
  });

  test("ignores cards not yet inserted", async () => {
    const { cardsService } = setupService();
    const card = generateInlineCard(inlineCardContent);
    expect(cardsService.getCardsIds([], [card])).toEqual([]);
  });
});

describe("CardsService - deckNeedToBeChanged", () => {
  const checkedCardIds = [7];
  const currentDeckName = "Default";
  const otherDeckName = "Other";

  test("returns false when the deck matches", async () => {
    const { cardsService } = setupService();
    AnkiConnectMock.setResponder(() => ({
      result: [{ deckName: currentDeckName }],
      error: null,
    }));
    await expect(
      cardsService.deckNeedToBeChanged(checkedCardIds, currentDeckName)
    ).resolves.toBe(false);
  });

  test("returns true when the deck differs", async () => {
    const { cardsService } = setupService();
    AnkiConnectMock.setResponder(() => ({
      result: [{ deckName: otherDeckName }],
      error: null,
    }));
    await expect(
      cardsService.deckNeedToBeChanged(checkedCardIds, currentDeckName)
    ).resolves.toBe(true);
  });

  test("returns false without cardsInfo", async () => {
    const { cardsService } = setupService();
    AnkiConnectMock.setResponder(() => ({ result: [], error: null }));
    await expect(
      cardsService.deckNeedToBeChanged(checkedCardIds, currentDeckName)
    ).resolves.toBe(false);
  });
});

describe("CardsService - setup", () => {
  test("pings Anki and creates models", async () => {
    const { cardsService } = setupService();
    AnkiConnectMock.respondWith(null);
    await expect(cardsService.setup()).resolves.toBeUndefined();
    const actions = AnkiConnectMock.requests.map((r) => r.action);
    expect(actions).toEqual([
      "version",
      "retrieveMediaFile",
      "multi",
      "multi",
    ]);
  });
});

describe("CardsService - execute", () => {
  const cardContent = "What is 2+2? :: 4\n";
  const createdNoteId = 111;
  const expectedBlockId = `^${createdNoteId}`;
  const insertSuccessMessage = "Inserted successfully 1/1 cards.";
  const deleteSuccessMessage = "Deleted successfully 1/1 cards.";
  const frontmatterDeckName = "Custom";
  const ankiDownMessage = "Error: Anki must be open with AnkiConnect installed.";
  const nothingToDoMessage = "Nothing to do. Everything is up to date";

  function mockAnkiFlowResponses(overrides: {
    addNotes?: unknown;
    notesInfo?: unknown;
    cardsInfo?: unknown;
  } = {}) {
    AnkiConnectMock.setResponder((request) => {
      switch (request.action) {
        case "addNotes":
          return { result: overrides.addNotes ?? [createdNoteId], error: null };
        case "notesInfo":
          return { result: overrides.notesInfo ?? null, error: null };
        case "cardsInfo":
          return { result: overrides.cardsInfo ?? [], error: null };
        default:
          return { result: null, error: null };
      }
    });
  }

  test("creates a new inline card and writes its id back", async () => {
    const { cardsService, app } = setupService({ [notePath]: cardContent });
    mockAnkiFlowResponses();

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(result).toContain(insertSuccessMessage);
    const createDeck = AnkiConnectMock.requests.find(
      (r) => r.action === "createDeck"
    );
    expect(createDeck?.params).toMatchObject({ deck: "Default" });
    const written = await app.vault.read(noteFile(app));
    expect(written).toContain(expectedBlockId);
    expect(written).toContain("cards-deck: Default");
  });

  test("returns an error when Anki is unreachable", async () => {
    const { cardsService, app } = setupService({ [notePath]: cardContent });
    AnkiConnectMock.setConnectionDown(true);

    const result = await cardsService.execute(noteFileForService(app), false);

    expect(result).toEqual([ankiDownMessage]);
  });

  test("reports cards that Anki refused to update", async () => {
    const content = `What is 2+2? :: 5\n^${noteIdInAnki}\n`;
    const outdated = generateInlineCard(cardContent);
    const { cardsService, app } = setupService({ [notePath]: content });
    AnkiConnectMock.setResponder(({ action, params }) => {
      if (action === "notesInfo") {
        return { result: [mirrorCardAsAnkiNote(noteIdInAnki, outdated)], error: null };
      }
      const isUpdate = JSON.stringify(params).includes("updateNote");
      return { result: isUpdate ? [{ result: null, error: "refused" }] : [], error: null };
    });

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(result).toEqual([
      "Updated successfully 0/1 cards.",
      "Error: Could not update 1 cards on Anki (refused)",
    ]);
  });

  test("uses the deck from frontmatter", async () => {
    const frontmatterContent =
      `---\ncards-deck: ${frontmatterDeckName}\n---\n${cardContent}`;
    const { cardsService, app } = setupService({
      [notePath]: frontmatterContent,
    });
    mockAnkiFlowResponses();

    await cardsService.execute(noteFileForService(app), true);

    const createDeck = AnkiConnectMock.requests.find(
      (r) => r.action === "createDeck"
    );
    expect(createDeck?.params).toMatchObject({ deck: frontmatterDeckName });
  });

  test("reports nothing to do when everything matches", async () => {
    const existingCardContent = `What is 2+2? :: 4\n^${noteIdInAnki}\n`;
    const generated = generateInlineCard(existingCardContent);
    const { cardsService, app } = setupService({ [notePath]: existingCardContent });
    mockAnkiFlowResponses({
      notesInfo: [mirrorCardAsAnkiNote(noteIdInAnki, generated)],
      cardsInfo: [{ deckName: "Default" }],
    });

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(result).toEqual([nothingToDoMessage]);
  });

  test("moves cards when only the deck changed", async () => {
    const content = `What is 2+2? :: 4\n^${noteIdInAnki}\n`;
    const { cardsService, app } = setupService({ [notePath]: content });
    mockAnkiFlowResponses({
      notesInfo: [mirrorCardAsAnkiNote(noteIdInAnki, generateInlineCard(content))],
      cardsInfo: [{ deckName: "Other" }],
    });

    await cardsService.execute(noteFileForService(app), true);

    const changeDeck = AnkiConnectMock.requests.find(
      (r) => r.action === "changeDeck"
    );
    expect(changeDeck?.params).toEqual({ cards: [7], deck: "Default" });
  });

  test("keeps a clean old-plugin card when Inline ID is on", async () => {
    const ankiNoteId = 1792015386098;
    const legacyNote = [
      "---",
      "cards-deck: Old plugin cards",
      "flashcards:",
      `  q-v4p9: { nid: ${ankiNoteId}, hash: 97ajaefb, sync: nkztwkvd }`,
      "---",
      "front :: back",
      "^q-v4p9",
      "",
    ].join("\n");
    const settings = createSettings({ inlineID: true });
    const parser = new Parser(new Regex(settings), settings);
    const generated = parser.generateFlashcards(
      legacyNote,
      "Old plugin cards",
      "Vault",
      "Note",
      []
    )[0];
    const { cardsService, app } = setupService(
      { [notePath]: legacyNote },
      { inlineID: true }
    );
    mockAnkiFlowResponses({
      notesInfo: [mirrorCardAsAnkiNote(ankiNoteId, generated)],
      cardsInfo: [{ deckName: "Old plugin cards" }],
    });

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(result).toEqual([nothingToDoMessage]);
    const notesInfo = AnkiConnectMock.requests.find(
      (request) => request.action === "notesInfo"
    );
    expect(notesInfo?.params).toEqual({ notes: [ankiNoteId] });
    expect(
      AnkiConnectMock.requests.some((request) => request.action === "addNotes")
    ).toBe(false);
    const written = await app.vault.read(noteFile(app));
    expect(written).toBe(legacyNote);
    expect(written).not.toMatch(/\^(\d{13})/);
  });

  test("updates an old-plugin card and leaves its label in the note", async () => {
    const ankiNoteId = 1791970143771;
    const legacyNote = [
      "---",
      "cards-deck: Old plugin cards",
      "flashcards:",
      `  q-hv4y: { nid: ${ankiNoteId}, hash: 97ajaefb, sync: ayqjbxpa }`,
      "---",
      "front :: back ^1791970182703",
      "^q-hv4y",
      "",
      "^1791970182702",
      "",
    ].join("\n");
    const generated = generateInlineCard(legacyNote);
    const { cardsService, app } = setupService({ [notePath]: legacyNote });
    const ankiNote = mirrorCardAsAnkiNote(ankiNoteId, generated);
    ankiNote.fields.Back = { value: "previous answer" };
    mockAnkiFlowResponses({
      notesInfo: [ankiNote],
      cardsInfo: [{ deckName: "Old plugin cards" }],
    });

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(result.some((line) => line.startsWith("Updated"))).toBe(true);
    expect(result.some((line) => line.startsWith("Inserted"))).toBe(false);
    const notesInfo = AnkiConnectMock.requests.find(
      (request) => request.action === "notesInfo"
    );
    expect(notesInfo?.params).toEqual({ notes: [ankiNoteId] });
    const deleted = AnkiConnectMock.requests.find(
      (request) => request.action === "deleteNotes"
    );
    expect(deleted).toBeUndefined();
    const added = AnkiConnectMock.requests.find(
      (request) => request.action === "addNotes"
    );
    expect(added).toBeUndefined();
    const written = await app.vault.read(noteFile(app));
    expect(written).toBe(legacyNote);
    expect(written).toContain("^q-hv4y");
    expect(written).toContain("flashcards:");
    expect(written).toContain("^1791970182702");
  });

  test("does not insert a new card when the old Anki note is missing", async () => {
    const ankiNoteId = 1791970143771;
    const legacyNote = [
      "---",
      "flashcards:",
      `  q-hv4y: { nid: ${ankiNoteId}, hash: 97ajaefb, sync: ayqjbxpa }`,
      "---",
      "front :: back",
      "^q-hv4y",
      "",
    ].join("\n");
    const { cardsService, app } = setupService({ [notePath]: legacyNote });
    mockAnkiFlowResponses({ notesInfo: [] });

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(result).toEqual([
      `Error: Anki note ${ankiNoteId} for ^q-hv4y was not found.`,
    ]);
    expect(
      AnkiConnectMock.requests.some((request) => request.action === "addNotes")
    ).toBe(false);
    const written = await app.vault.read(noteFile(app));
    expect(written).toBe(legacyNote);
  });

  test("deletes the old-plugin Anki note only after its label is removed", async () => {
    const ankiNoteId = 1791970143771;
    const strayId = "^1791970182702";
    const legacyNote = [
      "---",
      "flashcards:",
      `  q-hv4y: { nid: ${ankiNoteId}, hash: 97ajaefb, sync: ayqjbxpa }`,
      "---",
      "No card left",
      "",
      strayId,
      "",
    ].join("\n");
    const { cardsService, app } = setupService({ [notePath]: legacyNote });
    mockAnkiFlowResponses();

    const result = await cardsService.execute(noteFileForService(app), true);

    const deleted = AnkiConnectMock.requests.find(
      (request) => request.action === "deleteNotes"
    );
    expect(deleted?.params).toEqual({ notes: [ankiNoteId] });
    expect(result.some((line) => line.startsWith("Deleted"))).toBe(true);
    const written = await app.vault.read(noteFile(app));
    expect(written).toContain(strayId);
    expect(written).toContain("flashcards:");
  });

  test("deletes orphan block ids from Anki and the file", async () => {
    const orphanId = 1234567890123;
    const orphanContent = `Some text\n\n^${orphanId}\n`;
    const { cardsService, app } = setupService({
      [notePath]: orphanContent,
    });
    mockAnkiFlowResponses({
      notesInfo: [{ noteId: orphanId }],
    });

    const result = await cardsService.execute(noteFileForService(app), true);

    const deleted = AnkiConnectMock.requests.find(
      (r) => r.action === "deleteNotes"
    );
    expect(deleted?.params).toMatchObject({ notes: [orphanId] });
    expect(result).toContain(deleteSuccessMessage);
    const written = await app.vault.read(noteFile(app));
    expect(written).not.toContain(`^${orphanId}`);
  });

  test("keeps the other text when deleting several cards and adding one", async () => {
    const [firstId, secondId, keptId] = [
      1234567890121, 1234567890122, 1234567890123,
    ];
    const content =
      "---\ncards-deck: Default\n---\nNew :: Card\n\ntext\n\n" +
      `^${firstId}\nmore\n\n^${secondId}\nQ :: A\n^${keptId}\n`;
    const { cardsService, app } = setupService({ [notePath]: content });
    mockAnkiFlowResponses({
      notesInfo: [
        mirrorCardAsAnkiNote(keptId, generateInlineCard("Q :: A\n")),
      ],
    });

    await cardsService.execute(noteFileForService(app), true);

    expect(await app.vault.read(noteFile(app))).toBe(
      `---\ncards-deck: Default\n---\nNew :: Card\n${expectedBlockId}\n\n` +
        `text\n\nmore\n\nQ :: A\n^${keptId}\n`
    );
  });

  test("replaces the block id of cards missing in Anki in place", async () => {
    const content = (first: number, second: number) =>
      "---\ncards-deck: Default\n---\n" +
      `Q1 :: A1\n^${first}\n\nQ2 :: A2\n^${second}\n\ntext\n`;
    const newIds = [2234567890121, 2234567890122] as const;
    const { cardsService, app } = setupService({
      [notePath]: content(1234567890121, 1234567890122),
    });
    mockAnkiFlowResponses({ notesInfo: [{}, {}], addNotes: newIds });

    await cardsService.execute(noteFileForService(app), true);

    expect(await app.vault.read(noteFile(app))).toBe(content(...newIds));
  });

  test("shows a notice when a card cannot be added", async () => {
    const { cardsService, app } = setupService({ [notePath]: cardContent });
    mockAnkiFlowResponses({ addNotes: [null] });
    const noticeSpy = jest.spyOn(Notice.prototype, "constructor__");

    const result = await cardsService.execute(noteFileForService(app), true);

    expect(noticeSpy).toHaveBeenCalledWith(
      expect.stringContaining("could not add"),
      expect.anything()
    );
    expect(result).toContain("Inserted successfully 0/1 cards.");
  });
});
