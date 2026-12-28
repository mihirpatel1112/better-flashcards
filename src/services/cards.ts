import { Anki } from "src/services/anki";
import {
  App,
  FileSystemAdapter,
  FrontMatterCache,
  Notice,
  parseFrontMatterEntry,
  TFile,
} from "obsidian";
import { Parser } from "src/services/parser";
import { ISettings } from "src/conf/settings";
import { Card, AnkiNoteInfo } from "src/entities/card";
import { arrayBufferToBase64, prepareObsidianTag } from "src/utils";
import { Regex } from "src/conf/regex";
import { noticeTimeout } from "src/conf/constants";
import { Inlinecard } from "src/entities/inlinecard";

export class CardsService {
  private app: App;
  private settings: ISettings;
  private regex: Regex;
  private parser: Parser;
  private anki: Anki;

  private updateFile: boolean;
  private totalOffset: number;
  private file: string;
  private notifications: string[];
  private rejectedGlobalTags: string[] = [];

  constructor(app: App, settings: ISettings) {
    this.app = app;
    this.settings = settings;
    this.regex = new Regex(this.settings);
    this.parser = new Parser(this.regex, this.settings);
    this.anki = new Anki();
  }

  public async setup(): Promise<void> {
    this.regex.update(this.settings);
    await this.anki.ping();
    await this.anki.storeCodeHighlightMedias();
    await this.anki.createModels(
      this.settings.sourceSupport,
      this.settings.codeHighlightSupport
    );
  }

  public async execute(activeFile: TFile, skipSetup = false): Promise<string[]> {
    this.regex.update(this.settings);

    if (!skipSetup) {
      try {
        await this.anki.ping();
      } catch (err) {
        console.error(err);
        return ["Error: Anki must be open with AnkiConnect installed."];
      }
    }

    // Init for the execute phase
    this.updateFile = false;
    this.totalOffset = 0;
    this.notifications = [];
    const filePath = activeFile.basename;
    const sourcePath = activeFile.path;
    const fileCachedMetadata = this.app.metadataCache.getFileCache(activeFile);
    const vaultName = this.app.vault.getName();
    let globalTags: string[];

    // Parse frontmatter
    const frontmatter = fileCachedMetadata.frontmatter;
    let deckName: string;
    const cardsDeck = parseFrontMatterEntry(frontmatter, "cards-deck");
    if (typeof cardsDeck === "string" && cardsDeck.length > 0) {
      deckName = cardsDeck;
    } else if (this.settings.folderBasedDeck && activeFile.parent.path !== "/") {
      const folderDeck = activeFile.parent.path.split("/").join("::");
      deckName = this.settings.deck + "::" + folderDeck;
    } else {
      deckName = this.settings.deck;
    }

    try {
      if (!skipSetup) {
        await this.anki.storeCodeHighlightMedias();
        await this.anki.createModels(
          this.settings.sourceSupport,
          this.settings.codeHighlightSupport
        );
      }
      this.file = await this.app.vault.read(activeFile);
      if (!this.file.endsWith("\n")) {
        this.file += "\n";
      }
      globalTags = this.parseGlobalTags(frontmatter);
      const legacyLabels = this.parser.parseLegacyFlashcards(this.file);
      const ankiBlocks = this.parser.getAnkiIDsBlocks(this.file);
      const cards: Card[] = this.parser.generateFlashcards(
        this.file,
        deckName,
        vaultName,
        filePath,
        globalTags
      );
      this.reportRejectedTags();
      const lookupIds = [
        ...new Set(
          cards
            .filter((card) => card.inserted && card.id > 0)
            .map((card) => card.id)
        ),
      ];
      const ankiCards = lookupIds.length
        ? await this.anki.getCards(lookupIds)
        : undefined;
      const [cardsToCreate, cardsToUpdate, missingLegacy] =
        this.filterByUpdate(ankiCards, cards);
      for (const card of missingLegacy) {
        this.notifications.push(
          `Error: Anki note ${card.id} for ^${card.legacyBlockId} was not found.`
        );
      }
      const cardIds: number[] = this.getCardsIds(ankiCards, cards);
      let cardsToDelete: number[] = this.parser.getCardsToDelete(this.file);
      if (legacyLabels.size > 0) {
        const headerNids = new Set(legacyLabels.values());
        const missingNids = new Set(
          this.parser.legacyNidsMissingLabel(this.file, legacyLabels)
        );
        cardsToDelete = cardsToDelete.filter(
          (id) => headerNids.has(id) && missingNids.has(id)
        );
        for (const nid of missingNids) {
          if (!cardsToDelete.includes(nid)) {
            cardsToDelete.push(nid);
          }
        }
      }

      const deckNeedToBeChanged = await this.deckNeedToBeChanged(
        cardIds,
        deckName
      );
      const hasWork =
        cardsToCreate.length ||
        cardsToUpdate.length ||
        cardsToDelete.length ||
        deckNeedToBeChanged ||
        this.notifications.length;
      if (!hasWork) {
        return ["Nothing to do. Everything is up to date"];
      }
      if (
        !cardsToCreate.length &&
        !cardsToUpdate.length &&
        !cardsToDelete.length &&
        !deckNeedToBeChanged
      ) {
        return this.notifications;
      }

      await this.anki.createDeck(deckName);

      await this.insertMedias(cards, sourcePath);
      await this.deleteCardsOnAnki(cardsToDelete, ankiBlocks, cardsToCreate);
      await this.updateCardsOnAnki(cardsToUpdate);
      await this.insertCardsOnAnki(cardsToCreate, frontmatter, deckName);

      // Update decks if needed
      if (deckNeedToBeChanged) {
        try {
          await this.anki.changeDeck(cardIds, deckName);
          this.notifications.push("Cards moved in new deck");
        } catch (err) {
          console.error(err);
          return ["Error: Could not update deck the file."];
        }
      }

      // Update file
      if (this.updateFile) {
        try {
          await this.app.vault.modify(activeFile, this.file);
        } catch (err) {
          console.error(err);
          return ["Error: Could not update the file."];
        }
      }

      if (!this.notifications.length) {
        this.notifications.push("Nothing to do. Everything is up to date");
      }
      return this.notifications;
    } catch (err) {
      console.error(err);
      return [`Error: ${err}`];
    }
  }

  private async insertMedias(cards: Card[], sourcePath: string) {
    try {
      await this.generateMediaLinks(cards, sourcePath);
      await this.anki.storeMediaFiles(cards);
    } catch (err) {
      console.error(err);
    }
  }

  private async generateMediaLinks(cards: Card[], sourcePath: string) {
    if (this.app.vault.adapter instanceof FileSystemAdapter) {
      for (const card of cards) {
        for (const media of card.mediaNames) {
          const image = this.app.metadataCache.getFirstLinkpathDest(
            decodeURIComponent(media),
            sourcePath
          );
          try {
            const binaryMedia = await this.app.vault.readBinary(image);
            card.mediaBase64Encoded.push(arrayBufferToBase64(binaryMedia));
          } catch (err) {
            console.error(err);
          }
        }
      }
    }
  }

  private async insertCardsOnAnki(
    cardsToCreate: Card[],
    frontmatter: FrontMatterCache,
    deckName: string
  ): Promise<number> {
    if (cardsToCreate.length) {
      let insertedCards = 0;
      try {
        const ids = await this.anki.addCards(cardsToCreate);

        ids.map((id: number, index: number) => {
          cardsToCreate[index].id = id;
        });

        let total = 0;
        cardsToCreate.forEach((card) => {
          if (card.id === null) {
            new Notice(
              `Error, could not add: '${card.initialContent}'`,
              noticeTimeout
            );
          } else {
            if (card.reversed) { insertedCards += 2; } else { insertedCards++; }
          }
          if (card.reversed) { total += 2; } else { total++; }
        });

        this.updateFrontmatter(frontmatter, deckName);
        this.writeAnkiBlocks(cardsToCreate);

        this.notifications.push(
          `Inserted successfully ${insertedCards}/${total} cards.`
        );
        return insertedCards;
      } catch (err) {
        console.error(err);
        this.notifications.push(`Error: Could not write cards on Anki (${cardsToCreate.map(c => c.initialContent).join(", ")})`);
      }
    }
  }

  private updateFrontmatter(frontmatter: FrontMatterCache, deckName: string) {
    const cardsDeckLine = `cards-deck: ${deckName}\n`;
    const frontmatterMatch = this.file.match(/^---\n([\s\S]*?)\n---/);

    if (frontmatterMatch) {
      if (!frontmatterMatch[0].match(this.regex.cardsDeckLine)) {
        const oldBlock = frontmatterMatch[0];
        const newBlock = oldBlock.replace(/\n---$/, `\n${cardsDeckLine}---`);
        this.totalOffset += cardsDeckLine.length;
        this.file = newBlock + this.file.substring(oldBlock.length);
      }
    } else {
      const newFrontmatter = `---\n${cardsDeckLine}---\n\n`;
      this.totalOffset += newFrontmatter.length;
      this.file = newFrontmatter + this.file;
    }
  }

  private writeAnkiBlocks(cardsToCreate: Card[]) {
    for (const card of cardsToCreate) {
      if (card.id !== null && card.oldId) {
        // The card is being re-created, its stale block ID is replaced in place
        this.file = this.file.replace(`^${card.oldId}`, `^${card.id}`);
        this.updateFile = true;
      } else if (card.id !== null && !card.inserted) {
        let id = card.getIdFormat();
        if (card instanceof Inlinecard) {
          if (this.settings.inlineID) {
            id = " " + id;
          } else {
            id = "\n" + id;
          }
        }
        card.endOffset += this.totalOffset;
        const offset = card.endOffset;

        this.updateFile = true;
        this.file =
          this.file.substring(0, offset) +
          id +
          this.file.substring(offset, this.file.length + 1);
        this.totalOffset += id.length;
      }
    }
  }

  private async updateCardsOnAnki(cards: Card[]): Promise<number> {
    if (cards.length) {
      try {
        const results = await this.anki.updateCards(cards);
        const errors = (results ?? [])
          .map((result) => result?.error)
          .filter(Boolean);
        this.notifications.push(
          `Updated successfully ${cards.length - errors.length}/${cards.length} cards.`
        );
        if (errors.length) {
          this.notifications.push(
            `Error: Could not update ${errors.length} cards on Anki (${errors.join(", ")})`
          );
        }
      } catch (err) {
        console.error(err);
        this.notifications.push("Error: Could not update cards on Anki");
      }

      return cards.length;
    }
  }

  public async deleteCardsOnAnki(
    cards: number[],
    ankiBlocks: RegExpMatchArray[],
    cardsToCreate: Card[]
  ): Promise<number> {
    if (cards.length) {
      const blockIds = new Set(ankiBlocks.map((block) => Number(block[1])));
      const direct = cards.filter((id) => !blockIds.has(id));
      if (direct.length) {
        try {
          await this.anki.deleteCards(direct);
          this.notifications.push(
            `Deleted successfully ${direct.length}/${cards.length} cards.`
          );
        } catch (err) {
          console.error(err);
        }
      }

      let deletedCards = 0;
      // Go backwards so that the indexes of the remaining blocks stay valid
      for (const block of [...ankiBlocks].reverse()) {
        const id = Number(block[1]);

        if (cards.includes(id)) {
          try {
            await this.anki.deleteCards([id]);
            deletedCards++;

            this.updateFile = true;
            this.file =
              this.file.substring(0, block["index"]) +
              this.file.substring(
                block["index"] + block[0].length,
                this.file.length
              );
            for (const card of cardsToCreate) {
              if (card.endOffset > block["index"]) {
                card.endOffset -= block[0].length;
              }
            }
            this.notifications.push(
              `Deleted successfully ${deletedCards}/${cards.length} cards.`
            );
          } catch (err) {
            console.error(err);
          }
        }
      }

      return deletedCards;
    }
  }

  public filterByUpdate(
    ankiCards: AnkiNoteInfo[] | undefined,
    generatedCards: Card[]
  ) {
    let cardsToCreate: Card[] = [];
    const cardsToUpdate: Card[] = [];
    const cardsNotInAnki: Card[] = [];

    if (ankiCards) {
      for (const flashcard of generatedCards) {
        // Inserted means that anki blocks are available, that means that the card should
        // 	(the user can always delete it) be in Anki
        let ankiCard: AnkiNoteInfo | undefined;
        if (flashcard.inserted) {
          ankiCard = ankiCards.filter(
            (card: AnkiNoteInfo) => Number(card.noteId) === flashcard.id
          )[0];
          if (!ankiCard) {
            if (flashcard.legacyBlockId) {
              cardsNotInAnki.push(flashcard);
              continue;
            }
            flashcard.oldId = flashcard.id;
            flashcard.inserted = false;
            cardsToCreate.push(flashcard);
          } else if (!flashcard.match(ankiCard)) {
            flashcard.oldTags = ankiCard.tags;
            cardsToUpdate.push(flashcard);
          }
        } else {
          cardsToCreate.push(flashcard);
        }
      }
    } else {
      cardsToCreate = [...generatedCards];
    }

    return [cardsToCreate, cardsToUpdate, cardsNotInAnki];
  }

  public async deckNeedToBeChanged(cardsIds: number[], deckName: string) {
    const cardsInfo = await this.anki.cardsInfo(cardsIds);
    if (cardsInfo.length !== 0) {
      return cardsInfo[0].deckName !== deckName;
    }

    return false;
  }

  public getCardsIds(
    ankiCards: AnkiNoteInfo[] | undefined,
    generatedCards: Card[]
  ): number[] {
    let ids: number[] = [];

    if (ankiCards) {
      for (const flashcard of generatedCards) {
        let ankiCard: AnkiNoteInfo | undefined;
        if (flashcard.inserted) {
          ankiCard = ankiCards.filter(
            (card: AnkiNoteInfo) => Number(card.noteId) === flashcard.id
          )[0];
          if (ankiCard?.cards) {
            ids = ids.concat(ankiCard.cards);
          }
        }
      }
    }

    return ids;
  }

  public parseGlobalTags(frontmatter: FrontMatterCache): string[] {
    const property = this.settings.ankiTagsProperty;
    // An empty property name disables frontmatter tags
    const rawTags = property && parseFrontMatterEntry(frontmatter, property);
    this.rejectedGlobalTags = [];

    if (!rawTags) {
      return [];
    }

    // Keep a scalar value as one tag. Obsidian shows "demo, car" as invalid,
    // so the plugin must not split it into two Anki tags.
    const tags: unknown[] = Array.isArray(rawTags) ? rawTags : [rawTags];

    const accepted: string[] = [];
    for (const rawTag of tags) {
      const prepared = prepareObsidianTag(String(rawTag));
      if (prepared.rejected && !this.rejectedGlobalTags.includes(prepared.rejected)) {
        this.rejectedGlobalTags.push(prepared.rejected);
      }
      if (prepared.accepted) {
        accepted.push(prepared.accepted);
      }
    }
    return accepted;
  }

  private reportRejectedTags() {
    const rejected = [
      ...this.rejectedGlobalTags,
      ...this.parser.rejectedTags,
    ].filter((tag, index, all) => all.indexOf(tag) === index);
    if (rejected.length) {
      new Notice(
        `Rejected invalid tags: ${rejected.join(", ")}`,
        noticeTimeout
      );
    }
  }
}
