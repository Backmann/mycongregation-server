import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

/** «Убрано» for a general cleaning, or taken back (cleaning R-12). */
export class MarkCleaningDoneDto {
  @IsBoolean()
  done!: boolean;

  /** What ran out — for the coordinator's next purchase. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  shortage?: string | null;
}
