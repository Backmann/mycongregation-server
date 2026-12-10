import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

/** A special meeting of a visit, as written (special-events R-12). */
export class UpdateSpecialMeetingDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  time?: string;

  @IsOptional()
  @IsBoolean()
  elsewhere?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string | null;

  /** The meeting of the week it stands in for; null — an extra meeting. */
  @IsOptional()
  @IsIn(['midweek', 'weekend', null])
  replacesKind?: 'midweek' | 'weekend' | null;

  /** The language the talk is interpreted into; null — none. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  translateTo?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  invitedCongregations?: string[] | null;

  @IsOptional()
  @IsBoolean()
  cleaningAfter?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  /** The theme of the talk. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  theme?: string | null;
}

export class CreateSpecialMeetingDto extends UpdateSpecialMeetingDto {
  @IsUUID()
  visitId!: string;
}
