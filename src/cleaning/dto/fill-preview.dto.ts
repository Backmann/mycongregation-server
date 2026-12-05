import { IsDateString } from 'class-validator';

export class FillPreviewDto {
  /** Monday of the first week of the quarter. */
  @IsDateString()
  from!: string;
}
