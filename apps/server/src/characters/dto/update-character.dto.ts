import {
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

class AppearanceDto {
  @IsIn(["male", "female"])
  gender!: "male" | "female";

  @IsString()
  hairstyleId!: string;

  @IsString()
  hairColorId!: string;

  @IsString()
  outfitId!: string;

  @IsString()
  resourceVersion!: string;
}

export class UpdateCharacterDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => AppearanceDto)
  @IsObject()
  appearance?: AppearanceDto;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  positionX?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  positionY?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.5)
  @Max(2)
  scale?: number;
}
