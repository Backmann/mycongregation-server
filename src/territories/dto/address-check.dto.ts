import { IsString, MaxLength } from 'class-validator';

/** An address being typed: asked about, never stored from here (R-78). */
export class AddressCheckDto {
  @IsString()
  @MaxLength(300)
  address!: string;
}
