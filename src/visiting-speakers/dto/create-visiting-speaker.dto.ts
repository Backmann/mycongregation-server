import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateVisitingSpeakerDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  firstName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  lastName?: string;

  @IsOptional()
  @IsUUID()
  externalCongregationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  /** Public talk outline numbers this speaker gives. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @IsInt({ each: true })
  @Min(1, { each: true })
  // The catalogue takes outline numbers up to 999 (CreatePublicTalkDto):
  // a repertoire may hold any talk the catalogue may (1 December 2026).
  @Max(999, { each: true })
  talkNumbers?: number[];

  /** Районный старейшина — списки для приглашения такую карточку пропускают. */
  @IsOptional()
  @IsBoolean()
  circuitOverseer?: boolean;
}
