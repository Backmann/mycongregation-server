import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

/** The whole repertoire of one of our brothers, as the coordinator keeps it. */
export class SetOurRepertoireDto {
  // Up to 999, like the catalogue itself (CreatePublicTalkDto).
  @IsArray()
  @ArrayMaxSize(300)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(999, { each: true })
  talkNumbers!: number[];

  /**
   * The list the screen started from. Given, the save is refused when the
   * stored list is no longer that one (REPERTOIRE_CHANGED): two coordinators
   * — or a phone with a minute-old copy — would otherwise undo each other in
   * silence, since each sends the whole list (independent review,
   * 1 December 2026).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @IsInt({ each: true })
  previous?: number[];
}
