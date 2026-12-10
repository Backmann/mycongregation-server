import { IsIn } from 'class-validator';
import { NOT_NEEDED_REASONS } from '../without-login.service';

/** «Вход не нужен»: a word from the list, never free text (R-25). */
export class NotNeededDto {
  @IsIn(NOT_NEEDED_REASONS as unknown as string[])
  reason!: string;
}
