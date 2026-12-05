import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { CleaningSlotType } from '../../common/enums/cleaning-slot-type.enum';

export class FillCleaningItemDto {
  @IsDateString()
  weekStartDate!: string;

  @IsEnum(CleaningSlotType)
  slotType!: CleaningSlotType;

  @IsUUID()
  serviceGroupId!: string;
}

/** What the coordinator kept of the «Заполнить квартал» preview. */
export class FillCleaningDto {
  @IsArray()
  // Two slots a week, a quarter at a time — with room, but not unbounded.
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => FillCleaningItemDto)
  items!: FillCleaningItemDto[];
}
