# Splits the SQL of mariadb-dump into compressed parts in a folder. They can be loaded side by side & are all as of the same moment.
# `first` & `last` are loaded alone: databases, users & sequences before the tables, views, routines & events after them.
use strict;

my $folder = shift or die "No folder to write to.\n";
# what's in the parts, compared with the server afterwards.
open my $index, '>', "$folder/tables" or die $!;
my $large = 8_000_000;
my ($head, $database, $use, $is_system) = ('', '', '', 0);
my ($first, $last, $tables, $out);
my ($count, $size, $table, $bytes, $told) = (0, 0, '', 0, 0);
my ($in_code, $complete) = (0, 0);

sub part {
    open my $part, '|-', "zstd -q > $folder/$_[0].sql.zst" or die $!;
    print $part $head, $use;
    return $part;
}

while (<>) {
    # triggers, routines & events may have anything in their code, also lines like the ones below.
    $in_code = $1 eq ';;' if /^DELIMITER (;;?)$/;
    if ($in_code) {
        # goes on where it is.
    } elsif (/^-- Current Database: (`.+`)/) {
        ($first, $last) = (part('first'), part('last')) unless $first;
        $database = $1;
        $use = "USE $database;\n";
        $is_system = $database eq '`mysql`';
        print $last $use;
        $size = $large;
        $out = $first;
    } elsif (/^-- Table structure for table `(.+)`/ && !$is_system) {
        # many small tables share a part.
        if ($size >= $large) {
            close $tables or die if $tables;
            $tables = part('tables-' . ++$count);
            $size = 0;
        }
        ($table, $bytes, $told) = ($1, 0, 0);
        print $index "$database.`$table`\n" or die $!;
        print STDERR "\@0 $table\n";
        $out = $tables;
    } elsif (/^-- (Table|Sequence|Temporary table) structure for /) {
        $out = $first;
    } elsif (/^-- (Dumping (events|routines)|Final view structure|Flush) /) {
        $out = $last;
    } elsif (/^-- Dump completed/) {
        $complete = 1;
    }

    if (!$out) {
        # settings that every part needs.
        $head .= $_;
        next;
    }
    print $out $_ or die $!;
    $size += length;
    $bytes += length;
    if ($out == $tables && $bytes > $told + 4_000_000) {
        $told = $bytes;
        print STDERR "\@$bytes $table\n";
    }
}
for my $part ($first, $last, $tables) { close $part or die if $part; }
close $index or die;
die "The dump ended early.\n" unless $complete;
