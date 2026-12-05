import {
  IsBoolean,
  IsDateString,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** «Убрано» for a week's weekly cleaning, or taken back (cleaning R-06). */
export class MarkThoroughDoneDto {
  @IsDateString()
  weekStartDate!: string;

  @IsBoolean()
  done!: boolean;

  /** What ran out — gloves, a cleaner — for the coordinator. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  shortage?: string | null;
}
