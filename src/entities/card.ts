import { codeDeckExtension } from "src/conf/constants";
import { arraysEqual } from "src/utils";

export type AnkiCardPayload = {
  deckName: string;
  modelName: string;
  fields: Record<string, string>;
  tags: string[];
  id?: number;
};

export type AnkiNoteInfo = {
  noteId: number;
  fields: Record<string, { value: string }>;
  tags: string[];
  cards?: number[];
};

export abstract class Card {
  id: number;
  deckName: string;
  initialContent: string;
  fields: Record<string, string>;
  reversed: boolean;
  initialOffset: number;
  endOffset: number;
  tags: string[];
  inserted: boolean;
  mediaNames: string[];
  mediaBase64Encoded: string[];
  oldTags: string[];
  oldId: number;
  containsCode: boolean;
  modelName: string;
  legacyBlockId: string;

  constructor(
    id: number,
    deckName: string,
    initialContent: string,
    fields: Record<string, string>,
    reversed: boolean,
    initialOffset: number,
    endOffset: number,
    tags: string[],
    inserted: boolean,
    mediaNames: string[],
    containsCode = false
  ) {
    this.id = id;
    this.deckName = deckName;
    this.initialContent = initialContent;
    this.fields = fields;
    this.reversed = reversed;
    this.initialOffset = initialOffset
    this.endOffset = endOffset;
    this.tags = tags;
    this.inserted = inserted;
    this.mediaNames = mediaNames;
    this.mediaBase64Encoded = [];
    this.oldTags = [];
    this.oldId = null;
    this.containsCode = containsCode;
    this.modelName = "";
    this.legacyBlockId = "";
  }

  abstract toString(): string;
  abstract getCard(update: boolean): AnkiCardPayload;
  abstract getMedias(): object[];
  abstract getIdFormat(): string;

  match(card: AnkiNoteInfo): boolean {
    // TODO not supported currently
    // if (this.modelName !== card.modelName) {
    //     return false
    // }

    const fields: Array<[string, { value: string }]> = Object.entries(
      card.fields
    );
    // This is the case of a switch from a model to another one. It cannot be handeled
    if (fields.length !== Object.entries(this.fields).length) {
      return true;
    }

    for (const field of fields) {
      const fieldName = field[0];

      const ankiValue = this.normalizeFieldForComparison(field[1].value);

      const generatedValue = this.normalizeFieldForComparison(
        this.fields[fieldName]
      );

      if (ankiValue !== generatedValue) {
        return false;
      }
    }

    const ankiTags = card.tags.map((tag: string) => tag.toLowerCase());
    const generatedTags = this.tags.map((tag: string) => tag.toLowerCase());

    return arraysEqual(ankiTags, generatedTags);
  }

  getCodeDeckNameExtension() {
    return this.containsCode ? codeDeckExtension : "";
  }

  // Opening a note in Anki's editor rewrites its HTML in these ways
  private normalizeFieldForComparison(value: string): string {
    return value
      .replace(/&amp;/g, "&")
      .replace(/<br \/>/g, "<br>")
      .replace(/(<img\b[^>]*?\bsrc=)'([^']*)'/gi, '$1"$2"');
  }
}
