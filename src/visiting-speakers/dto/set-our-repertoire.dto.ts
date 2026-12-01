import { ArrayMaxSize, IsArray, IsInt, Max, Min } from 'class-validator';

/** The whole repertoire of one of our brothers, as the coordinator keeps it. */
export class SetOurRepertoireDto {
  @IsArray()
  @ArrayMaxSize(300)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(300, { each: true })
  talkNumbers!: number[];
}
